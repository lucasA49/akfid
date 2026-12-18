// Phase 2 : coordonnées chiffrées par commerce, RGPD (export, suppression, conservation),
// offres envoyées aux clients, statistiques.
import './setup-env.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, withTenant, withoutTenant } from '../src/db/index.js';
import { outbox } from '../src/lib/mail.js';
import { blindIndex, normalizePhone, open, seal } from '../src/lib/vault.js';
import { getCustomer, listCustomers } from '../src/repo/customers.js';
import { deliveriesDone } from '../src/services/campaigns.js';
import { encryptLegacyContacts, purgeInactiveCustomers } from '../src/services/privacy.js';
import { browser, csrfOf, startServer } from './helpers.js';

let server: Awaited<ReturnType<typeof startServer>>;
const PASSWORD = 'motdepasse-test-123';
let gerant: ReturnType<typeof browser>;
let vendeur: ReturnType<typeof browser>;
let slug = '';
let merchantId = '';
let ip = 0;
const nextIp = () => `10.3.9.${++ip}`;

async function enroll(values: Record<string, string>) {
  const res = await browser(server.base, nextIp()).post(`/c/${slug}`, values);
  assert.equal(res.status, 302, res.body);
  return res.location; // /carte/<lien secret>
}

async function customerIdByName(name: string) {
  return /\/espace\/client\/([0-9a-f-]{36})/.exec((await gerant.get(`/espace?q=${encodeURIComponent(name)}`)).body)?.[1] ?? '';
}

before(async () => {
  server = await startServer();
  gerant = browser(server.base, '10.3.0.1');
  await gerant.post('/inscription', { name: 'Boulangerie Phase Deux', owner: 'Alix', email: 'p2@exemple.fr', password: PASSWORD });
  slug = /\/c\/([a-z0-9-]+)/.exec((await gerant.get('/espace')).body)?.[1] ?? '';
  const [row] = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string }>('select merchant_id from auth_find_staff($1)', ['p2@exemple.fr']),
  );
  merchantId = row?.merchant_id ?? '';
  const team = await gerant.get('/espace/equipe');
  await gerant.post('/espace/equipe', { _csrf: csrfOf(team.body), name: 'Vince', email: 'vince@exemple.fr', password: PASSWORD });
  vendeur = browser(server.base, '10.3.0.2');
  await vendeur.post('/connexion', { email: 'vince@exemple.fr', password: PASSWORD });
  assert.ok(slug && merchantId);
});

after(async () => {
  await server.close();
  await closeDb();
});

describe('coordonnées des clients chiffrées, une clé par commerce', () => {
  test('le téléphone et l’e-mail ne sont jamais en clair dans la base', async () => {
    await enroll({ first_name: 'Chiffré', phone: '06 12 34 56 78', email: 'chiffre@exemple.fr', marketing: '1' });
    const [row] = await withTenant(merchantId, (tx) =>
      tx.query<Record<string, string | null>>(`select * from customers where first_name = 'Chiffré'`),
    );
    assert.ok(row);
    assert.equal(row.phone, null);
    assert.equal(row.email, null);
    assert.ok(row.phone_enc?.startsWith('v1.') && row.email_enc?.startsWith('v1.'));
    const dump = JSON.stringify(row);
    assert.doesNotMatch(dump, /0612345678|chiffre@exemple/);
    // L'application, elle, les relit en clair.
    const customer = await withTenant(merchantId, (tx) => getCustomer(tx, String(row.id)));
    assert.equal(customer?.phone, '0612345678');
    assert.equal(customer?.email, 'chiffre@exemple.fr');
  });

  test("la clé d'un commerce ne déchiffre rien chez un autre, et une donnée modifiée est refusée", () => {
    const sealed = seal('11111111-1111-4111-8111-111111111111', 'phone', '0600000000');
    assert.equal(open('11111111-1111-4111-8111-111111111111', 'phone', sealed), '0600000000');
    assert.throws(() => open('22222222-2222-4222-8222-222222222222', 'phone', sealed));
    assert.throws(() => open('11111111-1111-4111-8111-111111111111', 'email', sealed), 'liée au champ');
    const tampered = `${sealed!.slice(0, -2)}${sealed!.endsWith('A') ? 'B' : 'A'}A`;
    assert.throws(() => open('11111111-1111-4111-8111-111111111111', 'phone', tampered));
    assert.notEqual(
      blindIndex('11111111-1111-4111-8111-111111111111', 'phone', '0600000000'),
      blindIndex('22222222-2222-4222-8222-222222222222', 'phone', '0600000000'),
    );
  });

  test('recherche par téléphone (quel que soit le format) ou e-mail exact, et doublons refusés', async () => {
    assert.equal(normalizePhone('+33 6 12 34 56 78'), '0612345678');
    for (const q of ['0612345678', '+33612345678', '06 12 34 56 78', 'CHIFFRE@exemple.fr']) {
      const page = await gerant.get(`/espace?q=${encodeURIComponent(q)}`);
      assert.match(page.body, /Chiffré/, `recherche « ${q} »`);
    }
    const twice = await browser(server.base, nextIp()).post(`/c/${slug}`, { first_name: 'Copie', phone: '+33 6 12 34 56 78' });
    assert.equal(twice.status, 400);
    assert.match(twice.body, /déjà une carte/);
  });

  test('les anciennes coordonnées en clair sont chiffrées au démarrage', async () => {
    await withTenant(merchantId, (tx) =>
      tx.query(
        `insert into customers (merchant_id, token, code, auth_token, first_name, phone, email)
         values ($1, 'ancien-lien-secret-0001', 'ANC001', 'x', 'Ancien', '0699999999', 'ancien@exemple.fr')`,
        [merchantId],
      ),
    );
    assert.ok((await encryptLegacyContacts()) >= 1);
    const [row] = await withTenant(merchantId, (tx) =>
      tx.query<{ phone: string | null; phone_enc: string | null }>(`select phone, phone_enc from customers where code = 'ANC001'`),
    );
    assert.equal(row?.phone, null);
    assert.ok(row?.phone_enc);
    const found = await withTenant(merchantId, (tx) => listCustomers(tx, '0699999999'));
    assert.equal(found[0]?.email, 'ancien@exemple.fr');
  });
});

describe('RGPD', () => {
  test("export Excel des clients : réservé au gérant, et sans formule exécutable", async () => {
    await enroll({ first_name: '=HYPERLINK("x")', phone: '0611112222' });
    const csv = await gerant.get('/espace/export/clients.csv');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
    assert.match(csv.body, /Prénom;Téléphone;E-mail/);
    assert.match(csv.body, /0612345678/);
    assert.match(csv.body, /"'=HYPERLINK\(""x""\)"/, 'la formule est neutralisée');
    assert.equal((await vendeur.get('/espace/export/clients.csv')).status, 403);
  });

  test('le client télécharge ses données, puis gère son accord pour les offres', async () => {
    const card = await enroll({ first_name: 'Maud', email: 'maud@exemple.fr', marketing: '1' });
    const data = await browser(server.base).get(`${card}/mes-donnees`);
    assert.equal(data.status, 200);
    const json = JSON.parse(data.body) as { carte: { email: string; accepte_les_offres: boolean }; commerce: string };
    assert.equal(json.carte.email, 'maud@exemple.fr');
    assert.equal(json.carte.accepte_les_offres, true);
    assert.equal(json.commerce, 'Boulangerie Phase Deux');

    const evil = await browser(server.base).post(`${card}/offres`, { optin: '0' }, { origin: 'https://pirate.example' });
    assert.equal(evil.status, 403, 'un autre site ne peut pas envoyer ce formulaire');
    const off = await browser(server.base).post(`${card}/offres`, { optin: '0' });
    assert.match(off.location, /msg=offres_non/);
    assert.match((await browser(server.base).get(off.location)).body, /Vous ne recevez pas les offres/);
  });

  test('le client supprime lui-même sa carte : tout est effacé, le journal ne garde aucune donnée personnelle', async () => {
    const card = await enroll({ first_name: 'Effacée', phone: '0633334444' });
    const id = await customerIdByName('Effacée');
    await gerant.post(`/espace/client/${id}/points`, { _csrf: csrfOf((await gerant.get(`/espace/client/${id}`)).body), kind: 'ajout', delta: 3 });
    assert.equal((await browser(server.base).post(`${card}/supprimer`, {})).status, 302, 'sans la case cochée : rien');
    const done = await browser(server.base).post(`${card}/supprimer`, { confirm: '1' });
    assert.match(done.body, /Carte supprimée/);
    assert.equal((await browser(server.base).get(card)).status, 404);
    const left = await withTenant(merchantId, async (tx) => ({
      customers: await tx.query(`select 1 from customers where id = $1`, [id]),
      transactions: await tx.query(`select 1 from transactions where customer_id = $1`, [id]),
      audit: await tx.query<{ details: unknown }>(`select details from audit_log where action = 'client.suppression'`),
    }));
    assert.equal(left.customers.length, 0);
    assert.equal(left.transactions.length, 0, 'historique effacé aussi');
    assert.equal(left.audit.length, 1);
    assert.doesNotMatch(JSON.stringify(left.audit), /Effacée|0633334444/);
  });

  test('le gérant supprime un client à sa demande ; le vendeur ne peut pas', async () => {
    await enroll({ first_name: 'Partante', phone: '0655556666' });
    const id = await customerIdByName('Partante');
    const page = await gerant.get(`/espace/client/${id}`);
    assert.match(page.body, /Supprimer ce client/);
    const vendeurPage = await vendeur.get(`/espace/client/${id}`);
    assert.doesNotMatch(vendeurPage.body, /Supprimer ce client/);
    assert.equal((await vendeur.post(`/espace/client/${id}/supprimer`, { _csrf: csrfOf(vendeurPage.body), confirm: '1' })).status, 403);
    const res = await gerant.post(`/espace/client/${id}/supprimer`, { _csrf: csrfOf(page.body), confirm: '1' });
    assert.equal(res.location, '/espace?msg=client_supprime');
    assert.equal((await gerant.get(`/espace/client/${id}`)).status, 404);
  });

  test('les cartes sans passage depuis 3 ans sont supprimées, les autres restent', async () => {
    await withTenant(merchantId, async (tx) => {
      await tx.query(
        `insert into customers (merchant_id, token, code, auth_token, first_name, created_at)
         values ($1, 'vieille-carte-000000001', 'OLD001', 'x', 'Oubliée', now() - interval '4 years'),
                ($1, 'vieille-carte-000000002', 'OLD002', 'x', 'Fidèle', now() - interval '4 years')`,
        [merchantId],
      );
      const [fidele] = await tx.query<{ id: string }>(`select id from customers where code = 'OLD002'`);
      await tx.query(`insert into transactions (merchant_id, customer_id, delta, kind) values ($1, $2, 1, 'ajout')`, [
        merchantId,
        fidele?.id,
      ]);
    });
    assert.ok((await purgeInactiveCustomers()) >= 1);
    const codes = await withTenant(merchantId, (tx) =>
      tx.query<{ code: string }>(`select code from customers where code in ('OLD001', 'OLD002')`),
    );
    assert.deepEqual(codes.map((c) => c.code), ['OLD002']);
    const [log] = await withTenant(merchantId, (tx) =>
      tx.query<{ details: { cartes_supprimees: number } }>(`select details from audit_log where action = 'rgpd.purge'`),
    );
    assert.ok(log && log.details.cartes_supprimees >= 1);
  });

  test("l'application ne peut pas lancer la purge avec une autre durée", async () => {
    await assert.rejects(withoutTenant((tx) => tx.query(`select * from purge_inactive_customers(1)`)));
  });
});

describe('offres envoyées aux clients', () => {
  let optinCard = '';
  let noOptinCard = '';

  before(async () => {
    optinCard = await enroll({ first_name: 'Olivia', email: 'olivia@exemple.fr', marketing: '1' });
    noOptinCard = await enroll({ first_name: 'Noé', email: 'noe@exemple.fr' });
  });

  test('réservé au gérant', async () => {
    assert.equal((await vendeur.get('/espace/offres')).status, 403);
    assert.equal((await vendeur.get('/espace/statistiques')).status, 403);
  });

  test("seuls les clients qui l'ont accepté reçoivent l'offre (carte et e-mail)", async () => {
    const page = await gerant.get('/espace/offres');
    assert.equal(page.status, 200);
    const sentBefore = outbox.length;
    const res = await gerant.post('/espace/offres', {
      _csrf: csrfOf(page.body),
      title: 'Double points',
      body: 'Vos points comptent double ce week-end !',
      target: 'tous',
      days: '7',
    });
    assert.match(res.location, /msg=offre&n=\d+/);
    await deliveriesDone();

    assert.match((await browser(server.base).get(optinCard)).body, /Double points/);
    assert.doesNotMatch((await browser(server.base).get(noOptinCard)).body, /Double points/);

    const mails = outbox.slice(sentBefore);
    assert.ok(mails.some((m) => m.to === 'olivia@exemple.fr' && /Double points/.test(m.subject)));
    assert.ok(!mails.some((m) => m.to === 'noe@exemple.fr'), 'pas d’e-mail sans accord');
    const mail = mails.find((m) => m.to === 'olivia@exemple.fr');
    assert.match(mail?.text ?? '', /\/offres/, 'lien pour ne plus recevoir les offres');

    const list = await gerant.get('/espace/offres');
    assert.match(list.body, /Double points/);
    assert.match(list.body, /Prochain envoi possible/);
  });

  test('une seule offre par 24 heures', async () => {
    const page = await gerant.get('/espace/offres');
    const res = await gerant.post('/espace/offres', {
      _csrf: csrfOf(page.body),
      title: 'Encore une',
      body: 'Trop tôt',
      target: 'tous',
      days: '7',
    });
    assert.equal(res.status, 429);
  });

  test("arrêter l'offre la retire des cartes", async () => {
    const page = await gerant.get('/espace/offres');
    const id = /\/espace\/offres\/([0-9a-f-]{36})\/arreter/.exec(page.body)?.[1];
    assert.ok(id);
    const res = await gerant.post(`/espace/offres/${id}/arreter`, { _csrf: csrfOf(page.body) });
    assert.equal(res.location, '/espace/offres?msg=offre_arretee');
    assert.doesNotMatch((await browser(server.base).get(optinCard)).body, /Vos points comptent double/);
  });

  test('relance des clients inactifs : seuls les absents qui acceptent les offres sont visés', async () => {
    await withTenant(merchantId, (tx) =>
      tx.query(`update customers set created_at = now() - interval '100 days' where first_name = 'Olivia'`),
    );
    // La limite de 24 h s'applique : on la contourne dans ce test en datant la dernière offre d'hier (compte propriétaire).
    const { withOwner } = await import('../src/db/index.js');
    await withOwner((tx) => tx.query(`update campaigns set created_at = now() - interval '2 days'`));
    const page = await gerant.get('/espace/offres?cible=inactifs');
    assert.match(page.body, /value="inactifs" checked/);
    const res = await gerant.post('/espace/offres', {
      _csrf: csrfOf(page.body),
      title: 'Vous nous manquez',
      body: 'Un café offert pour votre retour.',
      target: 'inactifs',
      inactive_days: '90',
      days: '14',
    });
    assert.match(res.location, /msg=offre&n=1$/, 'seule Olivia est absente depuis plus de 90 jours et accepte les offres');
    await deliveriesDone();
    assert.match((await browser(server.base).get(optinCard)).body, /Vous nous manquez/);
  });
});

describe('statistiques', () => {
  test('la page affiche les chiffres, le graphique et son tableau', async () => {
    const page = await gerant.get('/espace/statistiques');
    assert.equal(page.status, 200);
    assert.match(page.body, /Passages par jour/);
    assert.match(page.body, /<svg viewBox="0 0 340 150" role="img" aria-label="Passages par jour/);
    assert.match(page.body, /Voir le tableau/);
    assert.match(page.body, /Clients qui ne viennent plus/);
    assert.match(page.body, /Vince/);
    const rows = page.body.match(/<tr><td>/g) ?? [];
    assert.equal(rows.length, 30, 'une ligne par jour');
  });
});
