// Phase 1 : plafond par vendeur, double vérification, mot de passe oublié, vérification de l'e-mail,
// panel super-admin, suspension d'un commerce.
import './setup-env.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../src/config.js';
import { closeDb, withOwner, withTenant, withoutTenant } from '../src/db/index.js';
import { outbox } from '../src/lib/mail.js';
import { base32Decode, currentStep, totpCode } from '../src/lib/totp.js';
import { upsertAdmin } from '../src/repo/admin.js';
import { browser, csrfOf, startServer } from './helpers.js';

let server: Awaited<ReturnType<typeof startServer>>;
const PASSWORD = 'motdepasse-test-123';
let gerant: ReturnType<typeof browser>;
let slug = '';
let customer = '';
let merchantId = '';

const secretOf = (html: string) => /<span class="code secret">([A-Z2-7 ]+)<\/span>/.exec(html)?.[1]?.replace(/ /g, '') ?? '';
const lastMailTo = (email: string) => [...outbox].reverse().find((m) => m.to === email);
const linkPath = (url: string) => new URL(url).pathname;

async function signup(name: string, email: string, ip: string) {
  const b = browser(server.base, ip);
  const res = await b.post('/inscription', { name, owner: 'Gérant', email, password: PASSWORD });
  assert.equal(res.status, 302, res.body);
  return b;
}

before(async () => {
  server = await startServer();
  gerant = await signup('Café Plafond', 'plafond@exemple.fr', '10.2.0.1');
  slug = /\/c\/([a-z0-9-]+)/.exec((await gerant.get('/espace')).body)?.[1] ?? '';
  await browser(server.base, '10.2.9.9').post(`/c/${slug}`, { first_name: 'Paul', phone: '0611111111' });
  customer = /\/espace\/client\/([0-9a-f-]{36})/.exec((await gerant.get('/espace?q=Paul')).body)?.[1] ?? '';
  const [row] = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string }>('select merchant_id from auth_find_staff($1)', ['plafond@exemple.fr']),
  );
  merchantId = row?.merchant_id ?? '';
  assert.ok(customer && merchantId);
});

after(async () => {
  await server.close();
  await closeDb();
});

describe('plafond de points par vendeur (choisi par le gérant)', () => {
  let vendeur: ReturnType<typeof browser>;

  before(async () => {
    const team = await gerant.get('/espace/equipe');
    await gerant.post('/espace/equipe', { _csrf: csrfOf(team.body), name: 'Vic', email: 'vic@exemple.fr', password: PASSWORD });
    vendeur = browser(server.base, '10.2.0.2');
    assert.equal((await vendeur.post('/connexion', { email: 'vic@exemple.fr', password: PASSWORD })).status, 302);
  });

  test('sans plafond, aucune limite', async () => {
    const page = await vendeur.get(`/espace/client/${customer}`);
    const res = await vendeur.post(`/espace/client/${customer}/points`, { _csrf: csrfOf(page.body), kind: 'ajout', delta: 50 });
    assert.match(res.location, /msg=ajout&n=50/);
  });

  test('avec un plafond, le vendeur est bloqué au-delà et le gérant est alerté', async () => {
    const settings = await gerant.get('/espace/reglages');
    await gerant.post('/espace/reglages', {
      _csrf: csrfOf(settings.body),
      name: 'Café Plafond',
      color: '#4f46e5',
      text_color: '#ffffff',
      reward_points: 10,
      reward_label: 'Un café',
      daily_cap: 60,
    });
    const page = await vendeur.get(`/espace/client/${customer}`);
    const csrf = csrfOf(page.body);
    let res = await vendeur.post(`/espace/client/${customer}/points`, { _csrf: csrf, kind: 'ajout', delta: 8 });
    assert.match(res.location, /msg=ajout&n=8/);
    res = await vendeur.post(`/espace/client/${customer}/points`, { _csrf: csrf, kind: 'ajout', delta: 5 });
    assert.match(res.location, /msg=plafond&n=2/, 'il ne reste que 2 points (50 + 8 déjà donnés)');
    const refused = await vendeur.get(res.location);
    assert.match(refused.body, /encore donner 2 points/);

    const dashboard = await gerant.get('/espace');
    assert.match(dashboard.body, /Vic<\/b> a atteint son plafond/);
    const team = await gerant.get('/espace/equipe');
    assert.match(team.body, /Aujourd’hui : 58 \/ 60 pts/);
  });

  test("le gérant n'a jamais de plafond", async () => {
    const page = await gerant.get(`/espace/client/${customer}`);
    const res = await gerant.post(`/espace/client/${customer}/points`, { _csrf: csrfOf(page.body), kind: 'ajout', delta: 500 });
    assert.match(res.location, /msg=ajout&n=500/);
  });

  test('un commerce ne peut pas changer lui-même son statut (essai, actif, suspendu)', async () => {
    await assert.rejects(
      withTenant(merchantId, (tx) => tx.query(`update merchants set status = 'actif'`)),
      /permission denied/,
    );
  });
});

describe('double vérification (code à 6 chiffres)', () => {
  const email = 'deuxfacteurs@exemple.fr';
  let b: ReturnType<typeof browser>;
  let secret = '';

  before(async () => {
    b = await signup('Boulangerie 2FA', email, '10.2.1.1');
  });

  test("activation : QR code, puis un code faux est refusé et le bon l'active", async () => {
    const page = await b.get('/espace/securite');
    secret = secretOf(page.body);
    assert.equal(base32Decode(secret).length, 20, 'clé de 160 bits');
    let res = await b.post('/espace/securite/activer', { _csrf: csrfOf(page.body), code: '000000' });
    assert.equal(res.status, 400);
    res = await b.post('/espace/securite/activer', { _csrf: csrfOf(page.body), code: totpCode(secret, currentStep()) });
    assert.equal(res.location, '/espace/securite?msg=2fa');
  });

  test('connexion : mot de passe puis code ; sans code, aucun accès', async () => {
    const c = browser(server.base, '10.2.1.2');
    const login = await c.post('/connexion', { email, password: PASSWORD });
    assert.equal(login.location, '/connexion/code');
    assert.equal((await c.get('/espace')).location, '/connexion', 'session en attente : espace fermé');
    assert.equal((await c.post('/connexion/code', { code: '123456' })).status, 401);
    // Le code de l'activation a déjà servi : il est refusé. Le suivant est accepté.
    assert.equal((await c.post('/connexion/code', { code: totpCode(secret, currentStep()) })).status, 401);
    const ok = await c.post('/connexion/code', { code: totpCode(secret, currentStep() + 1) });
    assert.equal(ok.location, '/espace');
    assert.equal((await c.get('/espace')).status, 200);
  });

  test('5 codes faux : il faut recommencer depuis le mot de passe', async () => {
    const c = browser(server.base, '10.2.1.3');
    await c.post('/connexion', { email, password: PASSWORD });
    for (let i = 0; i < 5; i++) await c.post('/connexion/code', { code: '000000' });
    assert.equal((await c.post('/connexion/code', { code: '000000' })).status, 429);
    assert.equal((await c.get('/connexion/code')).location, '/connexion');
  });

  test('obligatoire pour les gérants : sans elle, seule la page Mon compte est accessible', async () => {
    const before = config.gerantTwoFactorRequired;
    config.gerantTwoFactorRequired = true;
    try {
      const c = await signup('Pizzeria Obligée', 'obligee@exemple.fr', '10.2.1.4');
      assert.equal((await c.get('/espace')).location, '/espace/securite');
      assert.equal((await c.get('/espace/reglages')).location, '/espace/securite');
      const page = await c.get('/espace/securite');
      assert.equal(page.status, 200);
      assert.match(page.body, /obligatoire pour les gérants/);
      const res = await c.post('/espace/securite/activer', { _csrf: csrfOf(page.body), code: totpCode(secretOf(page.body), currentStep()) });
      assert.equal(res.location, '/espace/securite?msg=2fa');
      assert.equal((await c.get('/espace')).status, 200);
      const desactiver = await c.post('/espace/securite/desactiver', { _csrf: csrfOf(page.body) });
      assert.equal(desactiver.status, 403, 'un gérant ne peut pas la désactiver');
    } finally {
      config.gerantTwoFactorRequired = before;
    }
  });
});

describe('e-mails : vérification de l’adresse et mot de passe oublié', () => {
  test("l'inscription envoie un lien qui confirme l'adresse", async () => {
    const b = await signup('Fromagerie Mail', 'mail@exemple.fr', '10.2.2.1');
    await new Promise((r) => setTimeout(r, 50));
    const mail = lastMailTo('mail@exemple.fr');
    assert.ok(mail?.link, 'un e-mail de vérification est envoyé');
    assert.match((await b.get('/espace')).body, /Confirmez votre adresse e-mail/);
    const res = await browser(server.base).get(linkPath(mail.link.url));
    assert.match(res.body, /Adresse confirmée/);
    assert.doesNotMatch((await b.get('/espace')).body, /Confirmez votre adresse e-mail/);
    assert.equal((await browser(server.base).get(linkPath(mail.link.url))).status, 404, 'le lien ne sert qu’une fois');
  });

  test('mot de passe oublié : lien à usage unique, ancien mot de passe refusé, sessions fermées', async () => {
    const email = 'oubli@exemple.fr';
    const session = await signup('Épicerie Oubli', email, '10.2.2.2');
    const before = outbox.length;
    const res = await browser(server.base, '10.2.2.3').post('/mot-de-passe-oublie', { email });
    assert.match(res.body, /Si un compte existe/);
    const mail = lastMailTo(email);
    assert.ok(outbox.length > before && mail?.link && /reinitialisation/.test(mail.link.url));
    const link = linkPath(mail.link.url);

    assert.equal((await browser(server.base).get(link)).status, 200);
    const mismatch = await browser(server.base).post(link, { password: 'nouveau-mdp-123', confirmation: 'autre-chose-456' });
    assert.equal(mismatch.status, 400);
    const ok = await browser(server.base).post(link, { password: 'nouveau-mdp-123', confirmation: 'nouveau-mdp-123' });
    assert.equal(ok.location, '/connexion?msg=mdp');
    assert.equal((await browser(server.base).post(link, { password: 'encore-un-123', confirmation: 'encore-un-123' })).status, 404);

    assert.equal((await session.get('/espace')).location, '/connexion', 'les sessions ouvertes sont fermées');
    assert.equal((await browser(server.base, '10.2.2.4').post('/connexion', { email, password: PASSWORD })).status, 401);
    assert.equal((await browser(server.base, '10.2.2.4').post('/connexion', { email, password: 'nouveau-mdp-123' })).status, 302);
  });

  test("une adresse inconnue reçoit la même réponse, sans e-mail (on ne révèle pas qui a un compte)", async () => {
    const before = outbox.length;
    const res = await browser(server.base, '10.2.2.5').post('/mot-de-passe-oublie', { email: 'personne@exemple.fr' });
    assert.match(res.body, /Si un compte existe/);
    assert.equal(outbox.length, before);
  });
});

describe('panel super-admin', () => {
  const adminEmail = 'fondateur@exemple.fr';
  const adminPassword = 'mot-de-passe-admin-123';
  let admin: ReturnType<typeof browser>;
  let secret = '';

  before(async () => {
    assert.equal(await withOwner((tx) => upsertAdmin(tx, adminEmail, adminPassword)), 'cree');
    admin = browser(server.base, '10.2.3.1');
  });

  test("l'application ne peut pas lire les comptes admin, et les fonctions admin exigent une session vérifiée", async () => {
    await assert.rejects(withoutTenant((tx) => tx.query('select * from platform_admins')), /permission denied/);
    await assert.rejects(withoutTenant((tx) => tx.query('select * from admin_sessions')), /permission denied/);
    await assert.rejects(withoutTenant((tx) => tx.query(`select * from admin_merchants('faux')`)), /session admin invalide/);
  });

  test('connexion : mot de passe puis double vérification obligatoire', async () => {
    assert.equal((await admin.get('/admin')).location, '/admin/connexion');
    assert.equal((await admin.post('/admin/connexion', { email: adminEmail, password: 'faux' })).status, 401);
    const login = await admin.post('/admin/connexion', { email: adminEmail, password: adminPassword });
    assert.equal(login.location, '/admin/code');
    assert.equal((await admin.get('/admin')).location, '/admin/code', 'sans code : pas de tableau de bord');
    const setup = await admin.get('/admin/code');
    secret = secretOf(setup.body);
    assert.ok(secret, 'première connexion : QR code de configuration');
    assert.equal((await admin.post('/admin/code', { code: '000000' })).status, 401);
    const ok = await admin.post('/admin/code', { code: totpCode(secret, currentStep()) });
    assert.equal(ok.location, '/admin');
    const dashboard = await admin.get('/admin');
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.body, /Café Plafond/);
    assert.match(dashboard.body, /plafond@exemple\.fr/);
    assert.doesNotMatch(dashboard.body, /Paul/, 'aucune donnée de client final dans le panel');
  });

  test("suspendre un commerce déconnecte son équipe et bloque l'inscription des clients ; réactiver rétablit tout", async () => {
    const page = await admin.get('/admin');
    const csrf = csrfOf(page.body);
    assert.equal((await admin.post(`/admin/commerces/${merchantId}/statut`, { status: 'suspendu' })).status, 403, 'CSRF exigé');
    const res = await admin.post(`/admin/commerces/${merchantId}/statut`, { _csrf: csrf, status: 'suspendu' });
    assert.equal(res.location, '/admin?msg=statut');

    assert.equal((await gerant.get('/espace')).location, '/connexion', 'session du gérant fermée');
    const login = await browser(server.base, '10.2.3.2').post('/connexion', { email: 'plafond@exemple.fr', password: PASSWORD });
    assert.equal(login.status, 403);
    assert.match(login.body, /suspendu/);
    const enroll = await browser(server.base, '10.2.3.3').post(`/c/${slug}`, { first_name: 'Zoé', phone: '0622222222' });
    assert.equal(enroll.status, 400);

    await admin.post(`/admin/commerces/${merchantId}/statut`, { _csrf: csrf, status: 'actif' });
    const back = browser(server.base, '10.2.3.4');
    assert.equal((await back.post('/connexion', { email: 'plafond@exemple.fr', password: PASSWORD })).status, 302);
    gerant = back;

    const journal = await admin.get('/admin/journal');
    assert.match(journal.body, /Statut changé par l’admin/);
    assert.match(journal.body, /Connexion super-admin/);
  });

  test('déconnexion admin', async () => {
    const page = await admin.get('/admin');
    await admin.post('/admin/deconnexion', { _csrf: csrfOf(page.body) });
    assert.equal((await admin.get('/admin')).location, '/admin/connexion');
  });
});

describe('carte du client et surveillance', () => {
  test("la carte s'installe sur l'écran d'accueil à son nom", async () => {
    const enrolled = await browser(server.base, '10.2.4.1').post(`/c/${slug}`, { first_name: 'Lou', phone: '0633333333' });
    const card = await browser(server.base).get(enrolled.location);
    assert.match(card.body, /manifest\.webmanifest/);
    const manifest = await browser(server.base).get(`${enrolled.location}/manifest.webmanifest`);
    assert.match(manifest.body, new RegExp(`"start_url":"${enrolled.location}"`));
    assert.match(manifest.body, /Ma carte Café Plafond/);
  });

  test('page de santé pour la surveillance', async () => {
    const res = await browser(server.base).get('/sante');
    assert.equal(res.status, 200);
    assert.match(res.body, /"ok":true/);
  });
});

describe('garde-fou : le site ne se connecte jamais en propriétaire de la base', () => {
  test('aucun fichier du site n’utilise withOwner', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (full.endsWith('.ts')) files.push(full);
      }
    };
    for (const dir of ['web', 'services', 'wallet', 'lib', 'repo']) walk(path.join(ROOT, 'src', dir));
    for (const file of files) {
      const code = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(code, /withOwner\s*\(/, `${path.relative(ROOT, file)} ne doit pas utiliser withOwner`);
    }
  });
});
