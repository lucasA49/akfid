// Phase 3 : abonnements Stripe, API de l'application mobile (hors ligne, notifications),
// connexion aux caisses (SumUp, Zettle, Square). Aucune vraie requête ne part : fetch est intercepté.
import './setup-env.js';
import './phase3-env.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { closeDb, withOwner, withTenant, withoutTenant } from '../src/db/index.js';
import { setTotpSecret, useTotpStep } from '../src/repo/staff.js';
import { currentStep, newTotpSecret, totpCode } from '../src/lib/totp.js';
import { verifyStripeSignature } from '../src/services/billing.js';
import { pollSumUp } from '../src/services/pos.js';
import { config } from '../src/config.js';
import { readServiceAccount } from '../src/wallet/google.js';
import { browser, csrfOf, startServer } from './helpers.js';

const BASE_URL = 'http://localhost:3000';
const PASSWORD = 'motdepasse-test-123';
let server: Awaited<ReturnType<typeof startServer>>;
let ip = 0;
const nextIp = () => `10.5.${Math.floor(++ip / 200)}.${ip % 200}`;

// ---------- Faux services extérieurs ----------

interface Call {
  url: string;
  method: string;
  body: string;
}
const calls: Call[] = [];
let sumupItems: Record<string, unknown>[] = [];
let squareMerchant = 'SQ-MERCHANT-1';
const realFetch = globalThis.fetch;

function fake(url: string, init?: RequestInit): Response | null {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const u = new URL(url);
  if (u.host === 'api.stripe.com') {
    if (u.pathname === '/v1/checkout/sessions') return json({ url: 'https://checkout.stripe.com/c/pay/test' });
    if (u.pathname === '/v1/billing_portal/sessions') return json({ url: 'https://billing.stripe.com/p/session/test' });
  }
  if (u.host === 'exp.host') return json({ data: [{ status: 'ok' }] });
  if (u.host === 'connect.squareup.com') {
    if (u.pathname === '/oauth2/token') {
      return json({ access_token: 'sq-access', refresh_token: 'sq-refresh', expires_at: '2027-01-30T00:00:00Z', merchant_id: squareMerchant });
    }
    if (u.pathname === '/oauth2/revoke') return json({ success: true });
  }
  if (u.host === 'oauth.zettle.com') {
    if (u.pathname === '/token') return json({ access_token: 'zt-access', refresh_token: 'zt-refresh', expires_in: 7200 });
    if (u.pathname === '/users/self') return json({ uuid: 'user-1', organizationUuid: 'org-zettle-1' });
  }
  if (u.host === 'pusher.izettle.com') {
    return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : json({ signingKey: 'zettle-signing-key', status: 'ACTIVE' });
  }
  if (u.host === 'api.sumup.com') {
    if (u.pathname === '/token') return json({ access_token: 'su-access', refresh_token: 'su-refresh', expires_in: 3599 });
    if (u.pathname === '/v0.1/me') return json({ merchant_profile: { merchant_code: 'MSUMUP1' } });
    if (u.pathname.endsWith('/transactions/history')) return json({ items: sumupItems, links: [] });
  }
  return null;
}

before(async () => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith('http://127.0.0.1')) {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : '' });
      const response = fake(url, init);
      if (response) return response;
      throw new Error(`Requête inattendue vers ${url}`);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  server = await startServer();
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
  await closeDb();
});

// ---------- Outils ----------

async function signup(name: string, email: string) {
  const gerant = browser(server.base, nextIp());
  const res = await gerant.post('/inscription', { name, owner: 'Gérant', email, password: PASSWORD });
  assert.equal(res.status, 302, res.body);
  const [row] = await withoutTenant((tx) => tx.query<{ merchant_id: string }>('select merchant_id from auth_find_staff($1)', [email]));
  const slug = /\/c\/([a-z0-9-]+)/.exec((await gerant.get('/espace')).body)?.[1] ?? '';
  return { gerant, merchantId: row!.merchant_id, slug };
}

async function addSeller(gerant: ReturnType<typeof browser>, name: string, email: string) {
  const team = await gerant.get('/espace/equipe');
  await gerant.post('/espace/equipe', { _csrf: csrfOf(team.body), name, email, password: PASSWORD });
  const seller = browser(server.base, nextIp());
  await seller.post('/connexion', { email, password: PASSWORD });
  return seller;
}

async function enroll(slug: string, merchantId: string, firstName: string) {
  const res = await browser(server.base, nextIp()).post(`/c/${slug}`, { first_name: firstName, phone: `06${crypto.randomInt(10_000_000, 99_999_999)}` });
  const token = /\/carte\/([^/?]+)/.exec(res.location)?.[1] ?? '';
  const [row] = await withTenant(merchantId, (tx) =>
    tx.query<{ id: string; code: string; points: number }>('select id, code, points from customers where token = $1', [token]),
  );
  return { ...row!, token };
}

const pointsOf = async (merchantId: string, customerId: string) =>
  (await withTenant(merchantId, (tx) => tx.query<{ points: number }>('select points from customers where id = $1', [customerId])))[0]?.points;

async function api(method: string, path: string, body?: unknown, token?: string) {
  const res = await realFetch(`${server.base}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': nextIp(),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, data: (await res.json()) as Record<string, any> };
}

async function webhook(path: string, body: string, headers: Record<string, string>) {
  const res = await realFetch(`${server.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  return res.status;
}

function stripeHeader(body: string, secret = 'whsec_faux', at = Math.floor(Date.now() / 1000)) {
  return `t=${at},v1=${crypto.createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`;
}

let eventCount = 0;
async function stripeEvent(type: string, object: Record<string, unknown>, created = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify({ id: `evt_${++eventCount}`, type, created, data: { object } });
  return { status: await webhook('/stripe/webhook', body, { 'stripe-signature': stripeHeader(body) }), body };
}

const merchantRow = async (merchantId: string) =>
  (
    await withTenant(merchantId, (tx) =>
      tx.query<{ status: string; billing_status: string; plan: string | null; stripe_customer_id: string | null }>(
        'select status, billing_status, plan, stripe_customer_id from merchants',
      ),
    )
  )[0]!;

// =====================================================================

describe('abonnements payés par Stripe', () => {
  let shop: Awaited<ReturnType<typeof signup>>;
  let seller: ReturnType<typeof browser>;

  before(async () => {
    shop = await signup('Café Abonné', 'abonne@exemple.fr');
    seller = await addSeller(shop.gerant, 'Sam', 'sam-abonne@exemple.fr');
  });

  test('la signature des messages Stripe est vérifiée (clé, contenu, ancienneté)', () => {
    const body = Buffer.from('{"id":"evt"}');
    assert.equal(verifyStripeSignature(body, stripeHeader(body.toString()), 'whsec_faux'), true);
    assert.equal(verifyStripeSignature(body, stripeHeader(body.toString(), 'whsec_autre'), 'whsec_faux'), false);
    assert.equal(verifyStripeSignature(Buffer.from('{"id":"modifie"}'), stripeHeader(body.toString()), 'whsec_faux'), false);
    const old = stripeHeader(body.toString(), 'whsec_faux', Math.floor(Date.now() / 1000) - 600);
    assert.equal(verifyStripeSignature(body, old, 'whsec_faux'), false, 'un vieux message rejoué est refusé');
    assert.equal(verifyStripeSignature(body, undefined, 'whsec_faux'), false);
  });

  test('pendant l’essai, la page Abonnement propose les formules', async () => {
    const page = await shop.gerant.get('/espace/abonnement');
    assert.equal(page.status, 200);
    assert.match(page.body, /Essai gratuit/);
    assert.match(page.body, /Starter/);
    assert.match(page.body, /Pro/);
    assert.equal((await seller.get('/espace/abonnement')).status, 403, 'réservé au gérant');
  });

  test('choisir une formule ouvre la page de paiement Stripe, liée au commerce', async () => {
    const page = await shop.gerant.get('/espace/abonnement');
    const res = await shop.gerant.post('/espace/abonnement/choisir', { _csrf: csrfOf(page.body), plan: 'pro' });
    assert.equal(res.status, 303);
    assert.equal(res.location, 'https://checkout.stripe.com/c/pay/test');
    const call = calls.findLast((c) => c.url.endsWith('/v1/checkout/sessions'));
    const params = new URLSearchParams(call?.body);
    assert.equal(params.get('mode'), 'subscription');
    assert.equal(params.get('line_items[0][price]'), 'price_pro');
    assert.equal(params.get('subscription_data[metadata][merchant_id]'), shop.merchantId);
    assert.equal(params.get('customer_email'), 'abonne@exemple.fr');
    // Le navigateur doit accepter la redirection du formulaire vers Stripe et vers les caisses.
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /form-action 'self' https:\/\/checkout\.stripe\.com https:\/\/billing\.stripe\.com/);
    assert.match(csp, /https:\/\/connect\.squareup\.com/);
    assert.match(csp, /https:\/\/oauth\.zettle\.com/);
  });

  test('un message mal signé est refusé et ne change rien', async () => {
    const body = JSON.stringify({ id: 'evt_pirate', type: 'customer.subscription.updated', created: 1, data: { object: {} } });
    assert.equal(await webhook('/stripe/webhook', body, { 'stripe-signature': stripeHeader(body, 'whsec_pirate') }), 400);
    assert.equal((await merchantRow(shop.merchantId)).billing_status, 'aucun');
  });

  test('paiement réussi : abonnement actif, formule enregistrée, commerce activé', async () => {
    await stripeEvent('checkout.session.completed', {
      client_reference_id: shop.merchantId,
      customer: 'cus_123',
      subscription: 'sub_123',
      metadata: { merchant_id: shop.merchantId },
    });
    const { status } = await stripeEvent('customer.subscription.created', {
      id: 'sub_123',
      customer: 'cus_123',
      status: 'active',
      metadata: { merchant_id: shop.merchantId },
      items: { data: [{ price: { id: 'price_starter' }, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 }] },
    });
    assert.equal(status, 200);
    const row = await merchantRow(shop.merchantId);
    assert.equal(row.billing_status, 'actif');
    assert.equal(row.plan, 'starter');
    assert.equal(row.status, 'actif');
    assert.equal(row.stripe_customer_id, 'cus_123');
    assert.match((await shop.gerant.get('/espace/abonnement')).body, /Gérer mon abonnement/);
  });

  test('un message reçu deux fois, ou plus ancien que le dernier, ne change rien', async () => {
    const at = Math.floor(Date.now() / 1000) - 3600;
    const object = { id: 'sub_123', customer: 'cus_123', status: 'past_due', metadata: { merchant_id: shop.merchantId } };
    await stripeEvent('customer.subscription.updated', object, at);
    assert.equal((await merchantRow(shop.merchantId)).billing_status, 'actif', 'message plus ancien ignoré');
    const body = JSON.stringify({ id: 'evt_double', type: 'customer.subscription.updated', created: Math.floor(Date.now() / 1000), data: { object } });
    await webhook('/stripe/webhook', body, { 'stripe-signature': stripeHeader(body) });
    assert.equal((await merchantRow(shop.merchantId)).billing_status, 'impaye');
    await withOwner((tx) => tx.query(`update merchants set billing_status = 'actif' where id = $1`, [shop.merchantId]));
    await webhook('/stripe/webhook', body, { 'stripe-signature': stripeHeader(body) });
    assert.equal((await merchantRow(shop.merchantId)).billing_status, 'actif', 'le même message rejoué est ignoré');
  });

  test('formule Starter : offres, statistiques et caisse sont réservées à la formule Pro', async () => {
    assert.equal((await shop.gerant.get('/espace/offres')).status, 402);
    assert.equal((await shop.gerant.get('/espace/statistiques')).status, 402);
    assert.equal((await shop.gerant.get('/espace/caisse')).status, 402);
    assert.equal((await shop.gerant.get('/espace')).status, 200);
  });

  test("l'application ne peut pas se déclarer payée elle-même (seuls les messages Stripe le font)", async () => {
    await assert.rejects(
      withTenant(shop.merchantId, (tx) => tx.query(`update merchants set billing_status = 'actif', plan = 'pro'`)),
      /permission denied/,
    );
    await assert.rejects(withTenant(shop.merchantId, (tx) => tx.query('select * from billing_events')), /permission denied/);
  });

  test("abonnement arrêté : le gérant ne voit plus que la page Abonnement, les cartes des clients fonctionnent", async () => {
    const customer = await enroll(shop.slug, shop.merchantId, 'Fidèle');
    await stripeEvent('customer.subscription.deleted', {
      id: 'sub_123',
      customer: 'cus_123',
      status: 'canceled',
      metadata: { merchant_id: shop.merchantId },
    });
    assert.equal((await merchantRow(shop.merchantId)).billing_status, 'annule');
    const home = await shop.gerant.get('/espace');
    assert.equal(home.status, 302);
    assert.equal(home.location, '/espace/abonnement');
    const page = await shop.gerant.get('/espace/abonnement');
    assert.equal(page.status, 200);
    assert.match(page.body, /abonnement est arrêté/);
    assert.equal((await seller.get('/espace')).status, 402, 'le vendeur est prévenu');
    assert.equal((await browser(server.base, nextIp()).get(`/carte/${customer.token}`)).status, 200, 'la carte du client marche');
  });

  test('essai terminé sans abonnement : espace bloqué, sauf si l’admin a activé le commerce à la main', async () => {
    const late = await signup('Fleuriste En Retard', 'retard@exemple.fr');
    await withOwner((tx) => tx.query(`update merchants set created_at = now() - interval '31 days' where id = $1`, [late.merchantId]));
    const res = await late.gerant.get('/espace');
    assert.equal(res.location, '/espace/abonnement');
    assert.match((await late.gerant.get('/espace/abonnement')).body, /essai gratuit est terminé/);
    await withOwner((tx) => tx.query(`update merchants set status = 'actif' where id = $1`, [late.merchantId]));
    assert.equal((await late.gerant.get('/espace')).status, 200, 'paiement par virement, activé par l’admin');
  });
});

// =====================================================================

describe("API de l'application mobile", () => {
  let shop: Awaited<ReturnType<typeof signup>>;
  let other: Awaited<ReturnType<typeof signup>>;
  let token = '';
  let sellerToken = '';
  let client: Awaited<ReturnType<typeof enroll>>;
  let otherClient: Awaited<ReturnType<typeof enroll>>;

  before(async () => {
    shop = await signup('Boutique Appli', 'appli@exemple.fr');
    other = await signup('Concurrent Appli', 'concurrent@exemple.fr');
    await addSeller(shop.gerant, 'Lou', 'lou-appli@exemple.fr');
    client = await enroll(shop.slug, shop.merchantId, 'Mobile');
    otherClient = await enroll(other.slug, other.merchantId, 'Ailleurs');
  });

  test('connexion : mauvais mot de passe refusé, bon mot de passe donne un jeton', async () => {
    assert.equal((await api('POST', '/connexion', { email: 'appli@exemple.fr', password: 'faux-mot-de-passe' })).status, 401);
    const ok = await api('POST', '/connexion', { email: 'appli@exemple.fr', password: PASSWORD });
    assert.equal(ok.status, 200);
    token = ok.data.token;
    assert.ok(token.length > 30);
    const seller = await api('POST', '/connexion', { email: 'lou-appli@exemple.fr', password: PASSWORD });
    sellerToken = seller.data.token;
  });

  test('sans jeton valide, rien n’est accessible', async () => {
    assert.equal((await api('GET', '/moi')).status, 401);
    assert.equal((await api('GET', '/moi', undefined, 'jeton-invente')).status, 401);
    const me = await api('GET', '/moi', undefined, token);
    assert.equal(me.status, 200);
    assert.equal(me.data.commerce.nom, 'Boutique Appli');
    assert.equal(me.data.personne.role, 'gerant');
  });

  test('double vérification : le code à 6 chiffres est exigé', async () => {
    const secret = newTotpSecret();
    const [staff] = await withTenant(shop.merchantId, (tx) =>
      tx.query<{ id: string }>(`select id from staff where email = 'lou-appli@exemple.fr'`),
    );
    await withTenant(shop.merchantId, async (tx) => {
      await setTotpSecret(tx, staff!.id, secret);
      await useTotpStep(tx, staff!.id, currentStep() - 2);
    });
    const without = await api('POST', '/connexion', { email: 'lou-appli@exemple.fr', password: PASSWORD });
    assert.equal(without.status, 401);
    assert.equal(without.data.erreur, 'code_requis');
    const wrong = await api('POST', '/connexion', { email: 'lou-appli@exemple.fr', password: PASSWORD, code: '000000' });
    assert.equal(wrong.data.erreur, 'code_incorrect');
    const ok = await api('POST', '/connexion', {
      email: 'lou-appli@exemple.fr',
      password: PASSWORD,
      code: totpCode(secret, currentStep()),
    });
    assert.equal(ok.status, 200);
  });

  test('scan : la carte est trouvée par son code ou par le lien de la carte web', async () => {
    const byCode = await api('GET', `/clients/scan?texte=${client.code}`, undefined, token);
    assert.equal(byCode.data.client.prenom, 'Mobile');
    assert.equal(byCode.data.client.telephone, undefined, 'aucune coordonnée envoyée au téléphone');
    const byLink = await api('GET', `/clients/scan?texte=${encodeURIComponent(`${BASE_URL}/carte/${client.token}`)}`, undefined, token);
    assert.equal(byLink.data.client.id, client.id);
  });

  test('une opération renvoyée deux fois (file hors ligne) ne compte qu’une fois', async () => {
    const op = { id: crypto.randomUUID(), client: client.code, type: 'ajout', points: 3 };
    const first = await api('POST', '/operations', op, sellerToken);
    assert.equal(first.data.statut, 'ok', JSON.stringify(first.data));
    const again = await api('POST', '/operations', op, sellerToken);
    assert.equal(again.data.statut, 'ok');
    assert.equal(await pointsOf(shop.merchantId, client.id), 3);
  });

  test('opération faite hors ligne : acceptée et marquée, sauf si elle a plus de 72 heures', async () => {
    const earlier = new Date(Date.now() - 3600_000).toISOString();
    const ok = await api('POST', '/operations', { id: crypto.randomUUID(), client: client.code, type: 'ajout', points: 2, fait_le: earlier }, sellerToken);
    assert.equal(ok.data.statut, 'ok');
    const [last] = await withTenant(shop.merchantId, (tx) => tx.query<{ note: string }>('select note from transactions order by id desc limit 1'));
    assert.match(last!.note, /hors ligne/);
    const old = new Date(Date.now() - 80 * 3600_000).toISOString();
    const refused = await api('POST', '/operations', { id: crypto.randomUUID(), client: client.code, type: 'ajout', points: 2, fait_le: old }, sellerToken);
    assert.equal(refused.data.raison, 'trop_ancien');
    assert.equal(await pointsOf(shop.merchantId, client.id), 5);
  });

  test('récompense sans assez de points : refusée proprement', async () => {
    const res = await api('POST', '/operations', { id: crypto.randomUUID(), client: client.code, type: 'recompense' }, sellerToken);
    assert.equal(res.data.statut, 'refuse');
    assert.equal(res.data.raison, 'solde');
  });

  test('plafond du vendeur atteint : refus, et notification sur le téléphone du gérant', async () => {
    const reg = await api('POST', '/appareils', { jeton: 'ExponentPushToken[gerant-telephone-1]' }, token);
    assert.equal(reg.status, 200);
    assert.equal((await api('POST', '/appareils', { jeton: 'pas-un-jeton' }, token)).status, 400);
    await withOwner((tx) => tx.query('update merchants set daily_cap = 6 where id = $1', [shop.merchantId]));
    const before = calls.filter((c) => c.url.startsWith('https://exp.host')).length;
    const res = await api('POST', '/operations', { id: crypto.randomUUID(), client: client.code, type: 'ajout', points: 5 }, sellerToken);
    assert.equal(res.data.raison, 'plafond');
    assert.equal(res.data.reste, 1);
    await new Promise((r) => setTimeout(r, 50));
    const pushes = calls.filter((c) => c.url.startsWith('https://exp.host'));
    assert.equal(pushes.length, before + 1);
    assert.match(pushes.at(-1)!.body, /gerant-telephone-1/);
    assert.match(pushes.at(-1)!.body, /plafond/);
    assert.doesNotMatch(pushes.at(-1)!.body, /Mobile/, 'aucun nom de client dans la notification');
  });

  test("isolation : le jeton d'un commerce ne voit ni ne modifie les clients d'un autre", async () => {
    assert.equal((await api('GET', `/clients/scan?texte=${otherClient.code}`, undefined, token)).status, 404);
    const op = await api('POST', '/operations', { id: crypto.randomUUID(), client: otherClient.code, type: 'ajout', points: 1 }, token);
    assert.equal(op.data.raison, 'client_introuvable');
    assert.equal(await pointsOf(other.merchantId, otherClient.id), 0);
    const list = await api('GET', '/clients?q=Ailleurs', undefined, token);
    assert.equal(list.data.clients.length, 0);
  });

  test('déconnexion : le jeton ne marche plus et le téléphone ne reçoit plus de notifications', async () => {
    assert.equal((await api('POST', '/deconnexion', {}, token)).status, 200);
    assert.equal((await api('GET', '/moi', undefined, token)).status, 401);
    const devices = await withTenant(shop.merchantId, (tx) => tx.query('select * from push_devices'));
    assert.equal(devices.length, 0);
  });

  test('requête mal formée : réponse JSON claire', async () => {
    const res = await realFetch(`${server.base}/api/v1/connexion`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() },
      body: '{pas du json',
    });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { erreur: string }).erreur, 'invalide');
  });
});

// =====================================================================

describe('connexion aux caisses (SumUp, Zettle, Square)', () => {
  let shop: Awaited<ReturnType<typeof signup>>;
  let seller: ReturnType<typeof browser>;

  async function link(gerant: ReturnType<typeof browser>, provider: string) {
    const page = await gerant.get('/espace/caisse');
    const go = await gerant.post(`/espace/caisse/relier/${provider}`, { _csrf: csrfOf(page.body) });
    assert.equal(go.status, 303, go.body);
    const state = new URL(go.location).searchParams.get('state') ?? '';
    return gerant.get(`/espace/caisse/retour/${provider}?code=code-${provider}&state=${encodeURIComponent(state)}`);
  }

  async function scanForTicket(who: ReturnType<typeof browser>, customerId: string) {
    const page = await who.get(`/espace/client/${customerId}`);
    return who.post(`/espace/client/${customerId}/caisse`, { _csrf: csrfOf(page.body) });
  }

  function squarePayment(id: string, cents: number, merchant = 'SQ-MERCHANT-1') {
    const body = JSON.stringify({
      merchant_id: merchant,
      type: 'payment.updated',
      event_id: crypto.randomUUID(),
      data: { type: 'payment', id, object: { payment: { id, status: 'COMPLETED', amount_money: { amount: cents, currency: 'EUR' } } } },
    });
    const signature = crypto
      .createHmac('sha256', 'sq-webhook-key')
      .update(`${BASE_URL}/caisse/webhook/square${body}`)
      .digest('base64');
    return { body, signature };
  }

  before(async () => {
    shop = await signup('Bar Caisse', 'caisse@exemple.fr');
    seller = await addSeller(shop.gerant, 'Max', 'max-caisse@exemple.fr');
  });

  test('relier Square : la page du fournisseur reçoit un jeton « state » lié à la session', async () => {
    const page = await shop.gerant.get('/espace/caisse');
    const go = await shop.gerant.post('/espace/caisse/relier/square', { _csrf: csrfOf(page.body) });
    assert.match(go.location, /^https:\/\/connect\.squareup\.com\/oauth2\/authorize\?/);
    assert.match(go.location, /PAYMENTS_READ/);
    // Un « state » inventé (ou venant d'une autre session) est refusé.
    const forged = await shop.gerant.get('/espace/caisse/retour/square?code=abc&state=xyz.abc');
    assert.equal(forged.location, '/espace/caisse?msg=caisse_refus');
    const res = await link(shop.gerant, 'square');
    assert.equal(res.location, '/espace/caisse?msg=caisse_reliee');
    const [conn] = await withTenant(shop.merchantId, (tx) =>
      tx.query<{ account_id: string; access_token: string }>(`select account_id, access_token from pos_connections where provider = 'square'`),
    );
    assert.equal(conn?.account_id, 'SQ-MERCHANT-1');
    assert.ok(conn?.access_token.startsWith('v1.') && !conn.access_token.includes('sq-access'), 'jeton chiffré');
    assert.equal((await seller.get('/espace/caisse')).status, 403, 'réservé au gérant');
  });

  test('scan puis paiement Square : les points arrivent selon le montant (1 point par euro)', async () => {
    const customer = await enroll(shop.slug, shop.merchantId, 'Ticket');
    const wait = await scanForTicket(seller, customer.id);
    assert.match(wait.location, /msg=caisse_attente/);
    const { body, signature } = squarePayment('pay-1', 1250);
    assert.equal(await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': signature }), 200);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 12);
    // Le même paiement envoyé deux fois ne donne pas deux fois les points.
    assert.equal(await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': signature }), 200);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 12);
    const [t] = await withTenant(shop.merchantId, (tx) =>
      tx.query<{ kind: string; note: string }>('select kind, note from transactions where customer_id = $1', [customer.id]),
    );
    assert.equal(t?.kind, 'caisse');
    assert.match(t!.note, /Square · 12,50/);
  });

  test('message Square mal signé : refusé, aucun point', async () => {
    const customer = await enroll(shop.slug, shop.merchantId, 'Pirate');
    await scanForTicket(seller, customer.id);
    const { body } = squarePayment('pay-pirate', 99900);
    assert.equal(await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': 'c2lnbmF0dXJl' }), 403);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 0);
    await withTenant(shop.merchantId, (tx) => tx.query('delete from pos_visits'));
  });

  test('paiement d’abord, scan ensuite (moins de 3 minutes) : associé tout de suite', async () => {
    const customer = await enroll(shop.slug, shop.merchantId, 'Pressé');
    const { body, signature } = squarePayment('pay-2', 899);
    await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': signature });
    const res = await scanForTicket(seller, customer.id);
    assert.match(res.location, /msg=caisse_ok&n=8/);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 8);
  });

  test('un vieux paiement sans client (plus de 3 minutes) n’est pas donné au client suivant', async () => {
    const { body, signature } = squarePayment('pay-ancien', 5000);
    await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': signature });
    await withOwner((tx) => tx.query(`update pos_payments set created_at = now() - interval '5 minutes' where payment_id = 'pay-ancien'`));
    const customer = await enroll(shop.slug, shop.merchantId, 'Suivant');
    const res = await scanForTicket(seller, customer.id);
    assert.match(res.location, /msg=caisse_attente/);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 0);
    await withTenant(shop.merchantId, (tx) => tx.query('delete from pos_visits'));
  });

  test('règle « par passage » : le même nombre de points quel que soit le montant', async () => {
    const page = await shop.gerant.get('/espace/caisse');
    await shop.gerant.post('/espace/caisse/regle', {
      _csrf: csrfOf(page.body),
      pos_mode: 'passage',
      pos_euros_per_point: 1,
      pos_points_per_visit: 2,
    });
    const customer = await enroll(shop.slug, shop.merchantId, 'Passage');
    await scanForTicket(seller, customer.id);
    const { body, signature } = squarePayment('pay-3', 4590);
    await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': signature });
    assert.equal(await pointsOf(shop.merchantId, customer.id), 2);
    await shop.gerant.post('/espace/caisse/regle', { _csrf: csrfOf(page.body), pos_mode: 'montant', pos_euros_per_point: 5, pos_points_per_visit: 1 });
  });

  test('Zettle : abonnement aux paiements créé, messages vérifiés avec la clé du commerce', async () => {
    assert.equal((await link(shop.gerant, 'zettle')).location, '/espace/caisse?msg=caisse_reliee');
    const sub = calls.findLast((c) => c.url === 'https://pusher.izettle.com/organizations/self/subscriptions');
    const subBody = JSON.parse(sub!.body) as { uuid: string; eventNames: string[]; destination: string };
    assert.deepEqual(subBody.eventNames, ['PurchaseCreated']);
    assert.equal(subBody.destination, `${BASE_URL}/caisse/webhook/zettle`);
    assert.match(subBody.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-1[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'UUID version 1');

    const customer = await enroll(shop.slug, shop.merchantId, 'Zettle');
    await scanForTicket(seller, customer.id);
    const payload = JSON.stringify({ purchaseUuid: 'zt-purchase-1', amount: 2300, currency: 'EUR', created: new Date().toISOString() });
    const timestamp = new Date().toISOString();
    const message = JSON.stringify({ organizationUuid: 'org-zettle-1', messageId: 'm1', eventName: 'PurchaseCreated', payload, timestamp });
    const bad = crypto.createHmac('sha256', 'autre-cle').update(`${timestamp}.${payload}`).digest('hex');
    assert.equal(await webhook('/caisse/webhook/zettle', message, { 'x-izettle-signature': bad }), 403);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 0);
    const good = crypto.createHmac('sha256', 'zettle-signing-key').update(`${timestamp}.${payload}`).digest('hex');
    assert.equal(await webhook('/caisse/webhook/zettle', message, { 'x-izettle-signature': good }), 200);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 4, '23 € avec 1 point tous les 5 €');
    const test = JSON.stringify({ organizationUuid: 'org-zettle-1', messageId: 'm0', eventName: 'TestMessage', payload: { data: 'payload' } });
    assert.equal(await webhook('/caisse/webhook/zettle', test, {}), 200);
  });

  test('SumUp : les paiements sont lus dans l’historique et associés au client scanné', async () => {
    assert.equal((await link(shop.gerant, 'sumup')).location, '/espace/caisse?msg=caisse_reliee');
    const customer = await enroll(shop.slug, shop.merchantId, 'SumUp');
    await scanForTicket(seller, customer.id);
    sumupItems = [
      { id: 'su-1', amount: 15.5, currency: 'EUR', timestamp: new Date().toISOString(), status: 'SUCCESSFUL', type: 'PAYMENT' },
      { id: 'su-refund', amount: 15.5, currency: 'EUR', timestamp: new Date().toISOString(), status: 'SUCCESSFUL', type: 'REFUND' },
    ];
    assert.equal(await pollSumUp(shop.merchantId), 1);
    assert.equal(await pointsOf(shop.merchantId, customer.id), 3, '15,50 € avec 1 point tous les 5 €');
    assert.equal(await pollSumUp(shop.merchantId), 0, 'déjà lu : rien de nouveau');
    assert.equal(await pointsOf(shop.merchantId, customer.id), 3);
  });

  test("un compte de caisse ne peut pas être relié à deux commerces, et un message d'un compte inconnu est ignoré", async () => {
    const intrus = await signup('Intrus Caisse', 'intrus-caisse@exemple.fr');
    assert.equal((await link(intrus.gerant, 'square')).location, '/espace/caisse?msg=caisse_prise');
    squareMerchant = 'SQ-INCONNU';
    const { body, signature } = squarePayment('pay-x', 1000, 'SQ-INCONNU');
    assert.equal(await webhook('/caisse/webhook/square', body, { 'x-square-hmacsha256-signature': signature }), 200);
    const seen = await withTenant(intrus.merchantId, (tx) => tx.query('select * from pos_payments'));
    assert.equal(seen.length, 0);
  });

  test("l'application mobile peut aussi attendre le ticket de caisse", async () => {
    const login = await api('POST', '/connexion', { email: 'max-caisse@exemple.fr', password: PASSWORD });
    const me = await api('GET', '/moi', undefined, login.data.token);
    assert.equal(me.data.commerce.caisse, true);
    const customer = await enroll(shop.slug, shop.merchantId, 'Appli Caisse');
    const res = await api('POST', '/caisse', { client: customer.code }, login.data.token);
    assert.equal(res.data.statut, 'en_attente');
  });

  test('délier une caisse : le fournisseur est prévenu et les jetons sont effacés', async () => {
    const page = await shop.gerant.get('/espace/caisse');
    const res = await shop.gerant.post('/espace/caisse/zettle/delier', { _csrf: csrfOf(page.body) });
    assert.equal(res.location, '/espace/caisse?msg=caisse_deliee');
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.startsWith('https://pusher.izettle.com/organizations/self/subscriptions/')));
    const left = await withTenant(shop.merchantId, (tx) => tx.query<{ provider: string }>('select provider from pos_connections order by provider'));
    assert.deepEqual(left.map((r) => r.provider), ['square', 'sumup']);
  });
});

describe('Google Wallet chez un hébergeur sans fichier', () => {
  test('le compte de service peut venir d’une variable (base64 ou JSON brut)', () => {
    const fakeAccount = { type: 'service_account', client_email: 'akfid@projet.iam.gserviceaccount.com', private_key: 'CLE-FACTICE' };
    const before = config.google.serviceAccountJson;
    try {
      config.google.serviceAccountJson = Buffer.from(JSON.stringify(fakeAccount)).toString('base64');
      assert.equal(readServiceAccount().client_email, 'akfid@projet.iam.gserviceaccount.com');
      config.google.serviceAccountJson = JSON.stringify(fakeAccount);
      assert.equal(readServiceAccount().private_key, 'CLE-FACTICE');
      config.google.serviceAccountJson = Buffer.from('{"client_email":"x"}').toString('base64');
      assert.throws(() => readServiceAccount(), /incomplet/);
    } finally {
      config.google.serviceAccountJson = before;
    }
  });
});
