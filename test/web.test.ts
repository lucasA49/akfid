// Parcours complet à travers le site, comme un vrai navigateur.
import './setup-env.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb } from '../src/db/index.js';
import { browser, csrfOf, startServer } from './helpers.js';

let server: Awaited<ReturnType<typeof startServer>>;
const PASSWORD = 'motdepasse-test-123';

async function signup(name: string, email: string, ip: string) {
  const b = browser(server.base, ip);
  const res = await b.post('/inscription', { name, owner: 'Gérant', email, password: PASSWORD });
  assert.equal(res.status, 302, res.body);
  assert.equal(res.location, '/espace/reglages?msg=bienvenue');
  return b;
}

/** Inscrit un client via l'affiche et renvoie le lien de sa carte. */
async function enroll(slug: string, firstName: string, phone: string) {
  const res = await browser(server.base, '10.9.9.9').post(`/c/${slug}`, { first_name: firstName, phone });
  assert.equal(res.status, 302, res.body);
  return res.location;
}

let gerantA: ReturnType<typeof browser>;
let gerantB: ReturnType<typeof browser>;
let cardA = '';
let customerA = '';
let slugA = '';

before(async () => {
  server = await startServer();
  gerantA = await signup('Boulangerie Ange', 'a@exemple.fr', '10.0.0.1');
  gerantB = await signup('Pizzeria Bella', 'b@exemple.fr', '10.0.0.2');
  slugA = /\/c\/([a-z0-9-]+)/.exec((await gerantA.get('/espace')).body)?.[1] ?? '';
  cardA = await enroll(slugA, 'Alice', '06 11 22 33 44');
  const search = await gerantA.get('/espace?q=Alice');
  customerA = /\/espace\/client\/([0-9a-f-]{36})/.exec(search.body)?.[1] ?? '';
  assert.ok(customerA, 'le client doit apparaître dans la liste');
});

after(async () => {
  await server.close();
  await closeDb();
});

describe('commerçant', () => {
  test('pages protégées sans connexion', async () => {
    const res = await browser(server.base).get('/espace');
    assert.equal(res.status, 302);
    assert.equal(res.location, '/connexion');
  });

  test('e-mail déjà utilisé refusé', async () => {
    const res = await browser(server.base, '10.0.0.3').post('/inscription', {
      name: 'Doublon',
      owner: 'X',
      email: 'A@exemple.fr',
      password: PASSWORD,
    });
    assert.equal(res.status, 400);
    assert.match(res.body, /existe déjà/);
  });

  test('mauvais mot de passe refusé, bon mot de passe accepté', async () => {
    const b = browser(server.base, '10.0.0.4');
    assert.equal((await b.post('/connexion', { email: 'a@exemple.fr', password: 'faux' })).status, 401);
    const ok = await b.post('/connexion', { email: 'a@exemple.fr', password: PASSWORD });
    assert.equal(ok.status, 302);
    assert.equal(ok.location, '/espace');
  });

  test('trop d’essais de mot de passe bloqués', async () => {
    const b = browser(server.base, '10.0.0.5');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await b.post('/connexion', { email: 'b@exemple.fr', password: 'faux' })).status;
    assert.equal(last, 429);
  });

  test('ajout de points, récompense, solde insuffisant', async () => {
    const page = await gerantA.get(`/espace/client/${customerA}`);
    const csrf = csrfOf(page.body);
    const action = `/espace/client/${customerA}/points`;

    let res = await gerantA.post(action, { _csrf: csrf, kind: 'ajout', delta: 7, note: 'achat 25 €' });
    assert.match(res.location, /msg=ajout&n=7/);
    res = await gerantA.post(action, { _csrf: csrf, kind: 'ajout', delta: 5 });
    assert.match(res.location, /msg=ajout&n=5/);
    res = await gerantA.post(action, { _csrf: csrf, kind: 'ajout', delta: 0 });
    assert.match(res.location, /msg=invalide/);
    res = await gerantA.post(action, { _csrf: csrf, kind: 'ajout', delta: 5000 });
    assert.match(res.location, /msg=invalide/);
    res = await gerantA.post(action, { _csrf: csrf, kind: 'recompense' });
    assert.match(res.location, /msg=recompense&n=-10/);
    res = await gerantA.post(action, { _csrf: csrf, kind: 'recompense' });
    assert.match(res.location, /msg=solde/);
    res = await gerantA.post(action, { _csrf: csrf, kind: 'correction', delta: -1, note: 'erreur' });
    assert.match(res.location, /msg=correction&n=-1/);

    const card = await browser(server.base).get(cardA);
    assert.match(card.body, /data-points>1</);
    const history = await gerantA.get(`/espace/client/${customerA}`);
    assert.match(history.body, /achat 25 €/);
  });

  test('formulaire sans jeton CSRF refusé', async () => {
    const res = await gerantA.post(`/espace/client/${customerA}/points`, { kind: 'ajout', delta: 3 });
    assert.equal(res.status, 403);
  });

  test('recherche par code exact ouvre la fiche (même en minuscules)', async () => {
    const page = await gerantA.get(`/espace/client/${customerA}`);
    const code = /<span class="code">([A-Z0-9]{6})<\/span>/.exec(page.body)?.[1] ?? '';
    const res = await gerantA.get(`/espace?q=${code.toLowerCase()}`);
    assert.equal(res.location, `/espace/client/${customerA}`);
  });
});

describe('isolation entre commerces (à travers le site)', () => {
  test("B ne voit pas la fiche d'un client de A", async () => {
    const res = await gerantB.get(`/espace/client/${customerA}`);
    assert.equal(res.status, 404);
    assert.doesNotMatch(res.body, /Alice/);
  });

  test("B ne peut pas ajouter de points à un client de A", async () => {
    const csrf = csrfOf((await gerantB.get('/espace')).body);
    const res = await gerantB.post(`/espace/client/${customerA}/points`, { _csrf: csrf, kind: 'ajout', delta: 100 });
    assert.equal(res.status, 404);
    const card = await browser(server.base).get(cardA);
    assert.match(card.body, /data-points>1</);
  });

  test("la recherche de B ne trouve pas les clients de A", async () => {
    const res = await gerantB.get('/espace?q=Alice');
    assert.match(res.body, /Aucun client trouvé/);
  });

  test("un identifiant invalide ne provoque pas d'erreur", async () => {
    assert.equal((await gerantA.get("/espace/client/1' or '1'='1")).status, 404);
  });
});

describe('vendeur', () => {
  let vendeur: ReturnType<typeof browser>;

  before(async () => {
    const team = await gerantA.get('/espace/equipe');
    const res = await gerantA.post('/espace/equipe', {
      _csrf: csrfOf(team.body),
      name: 'Léo',
      email: 'leo@exemple.fr',
      password: PASSWORD,
    });
    assert.equal(res.location, '/espace/equipe?msg=vendeur');
    vendeur = browser(server.base, '10.0.0.7');
    assert.equal((await vendeur.post('/connexion', { email: 'leo@exemple.fr', password: PASSWORD })).status, 302);
  });

  test('peut ajouter des points', async () => {
    const page = await vendeur.get(`/espace/client/${customerA}`);
    assert.doesNotMatch(page.body, /Corriger le solde/);
    const res = await vendeur.post(`/espace/client/${customerA}/points`, { _csrf: csrfOf(page.body), kind: 'ajout', delta: 2 });
    assert.match(res.location, /msg=ajout&n=2/);
    const history = await gerantA.get(`/espace/client/${customerA}`);
    assert.match(history.body, /Léo/, "l'historique indique qui a donné les points");
  });

  test('ne peut ni corriger un solde, ni changer les réglages, ni gérer l’équipe', async () => {
    const csrf = csrfOf((await vendeur.get('/espace')).body);
    const correction = await vendeur.post(`/espace/client/${customerA}/points`, {
      _csrf: csrf,
      kind: 'correction',
      delta: 500,
      note: 'triche',
    });
    assert.equal(correction.status, 403);
    assert.equal((await vendeur.get('/espace/reglages')).status, 403);
    assert.equal((await vendeur.get('/espace/equipe')).status, 403);
    assert.equal((await vendeur.post('/espace/reglages', { _csrf: csrf, name: 'Piraté' })).status, 403);
  });

  test('un vendeur désactivé est déconnecté immédiatement', async () => {
    const team = await gerantA.get('/espace/equipe');
    const id = /\/espace\/equipe\/([0-9a-f-]{36})\/desactiver/.exec(team.body)?.[1] ?? '';
    await gerantA.post(`/espace/equipe/${id}/desactiver`, { _csrf: csrfOf(team.body) });
    const res = await vendeur.get('/espace');
    assert.equal(res.location, '/connexion');
    const login = await browser(server.base, '10.0.0.8').post('/connexion', { email: 'leo@exemple.fr', password: PASSWORD });
    assert.equal(login.status, 401);
  });
});

describe('client', () => {
  test('inscription en double refusée', async () => {
    const res = await browser(server.base, '10.9.9.8').post(`/c/${slugA}`, { first_name: 'Alice', phone: '0611223344' });
    assert.equal(res.status, 400);
    assert.match(res.body, /déjà une carte/);
  });

  test('il faut un téléphone ou un e-mail', async () => {
    const res = await browser(server.base, '10.9.9.8').post(`/c/${slugA}`, { first_name: 'Zoé' });
    assert.equal(res.status, 400);
    assert.match(res.body, /téléphone ou votre e-mail/);
  });

  test('le même téléphone peut avoir une carte dans un autre commerce', async () => {
    const slugB = /\/c\/([a-z0-9-]+)/.exec((await gerantB.get('/espace')).body)?.[1] ?? '';
    await enroll(slugB, 'Alice', '0611223344');
  });

  test('les champs sont protégés contre l’injection de code (XSS)', async () => {
    const link = await enroll(slugA, '<script>alert(1)</script>', '0699999999');
    const card = await browser(server.base).get(link);
    assert.doesNotMatch(card.body, /<script>alert/);
    assert.match(card.body, /&lt;script&gt;/);
  });

  test('carte inconnue : 404', async () => {
    assert.equal((await browser(server.base).get('/carte/inexistant-123456789')).status, 404);
  });

  test('mise à jour en direct de la carte', async () => {
    const controller = new AbortController();
    const stream = await fetch(`${server.base}${cardA}/live`, { signal: controller.signal });
    assert.match(stream.headers.get('content-type') ?? '', /^text\/event-stream/);
    const reader = stream.body!.getReader();

    const page = await gerantA.get(`/espace/client/${customerA}`);
    await gerantA.post(`/espace/client/${customerA}/points`, { _csrf: csrfOf(page.body), kind: 'ajout', delta: 4 });

    let received = '';
    while (!received.includes('data:')) received += new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    assert.match(received, /"points":7/);
  });

  test('Apple et Google Wallet : 404 tant que non configurés', async () => {
    assert.equal((await browser(server.base).get(`${cardA}/apple.pkpass`)).status, 404);
    assert.equal((await browser(server.base).get(`${cardA}/google`)).status, 404);
  });
});

describe('sécurité du navigateur', () => {
  test('en-têtes de sécurité présents', async () => {
    const res = await browser(server.base).get('/');
    assert.match(res.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('aucun script écrit directement dans les pages', async () => {
    for (const path of ['/', '/connexion', cardA, `/espace/client/${customerA}`, '/espace/reglages', '/espace/scanner']) {
      const res = path.startsWith('/espace') ? await gerantA.get(path) : await browser(server.base).get(path);
      assert.doesNotMatch(res.body, /<script>(?!<\/script>)/, `script en ligne trouvé dans ${path}`);
      assert.doesNotMatch(res.body, /onclick=/, `gestionnaire en ligne trouvé dans ${path}`);
    }
  });

  test('réglages, affiche, logo et application installable', async () => {
    const settings = await gerantA.get('/espace/reglages');
    const res = await gerantA.post('/espace/reglages', {
      _csrf: csrfOf(settings.body),
      name: 'Boulangerie Ange',
      color: '#0EA5E9',
      text_color: '#111827',
      reward_points: 12,
      reward_label: 'Un croissant offert',
    });
    assert.equal(res.location, '/espace/reglages?msg=reglages');
    const card = await browser(server.base).get(cardA);
    assert.match(card.body, /Un croissant offert/);
    assert.match(card.body, /--c:#0ea5e9/);
    assert.equal((await gerantA.get('/espace/affiche')).status, 200);
    const logo = await browser(server.base).get(`/logo/${slugA}.png`);
    assert.equal(logo.headers.get('content-type'), 'image/png');
    const manifest = await browser(server.base).get('/manifest.webmanifest');
    assert.match(manifest.body, /"start_url":"\/espace"/);
    assert.equal((await browser(server.base).get('/vendor/html5-qrcode.min.js')).status, 200);
  });

  test('déconnexion', async () => {
    const b = browser(server.base, '10.0.0.9');
    await b.post('/connexion', { email: 'b@exemple.fr', password: PASSWORD });
    const page = await b.get('/espace');
    assert.equal(page.status, 200);
    await b.post('/deconnexion', { _csrf: csrfOf(page.body) });
    assert.equal((await b.get('/espace')).location, '/connexion');
  });
});
