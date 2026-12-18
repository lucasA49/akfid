// Apple Wallet et Google Wallet, testés avec de FAUX certificats générés pour l'occasion.
// Aucun compte Apple ou Google n'est contacté : les appels à Google sont simulés.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 1. Faux certificats Apple (autorité « WWDR » + certificat de carte) et faux compte de service Google.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akfid-wallet-'));
const ssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'wwdr.pem', '-days', '2', '-subj', '/CN=Faux WWDR');
ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'pass.key', '-out', 'pass.csr', '-subj', '/UID=pass.test.akfid/CN=Pass Type ID: pass.test.akfid/OU=TEAM123456');
ssl('x509', '-req', '-in', 'pass.csr', '-CA', 'wwdr.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'pass.pem', '-days', '2');
const google = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
fs.writeFileSync(
  path.join(dir, 'google.json'),
  JSON.stringify({ client_email: 'akfid@test.iam.gserviceaccount.com', private_key: google.privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
);

Object.assign(process.env, {
  BASE_URL: 'https://akfid.test',
  APPLE_PASS_TYPE_ID: 'pass.test.akfid',
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_CERT_FILE: path.join(dir, 'pass.pem'),
  APPLE_KEY_FILE: path.join(dir, 'pass.key'),
  APPLE_WWDR_FILE: path.join(dir, 'wwdr.pem'),
  APPLE_APNS_HOST: 'localhost:1', // aucun vrai push n'est envoyé
  GOOGLE_ISSUER_ID: '3388000000000000000',
  GOOGLE_SERVICE_ACCOUNT_FILE: path.join(dir, 'google.json'),
  GERANT_2FA: 'facultatif', // ces tests portent sur Wallet ; la double vérification a ses propres tests
});

// 2. Les appels vers Google sont interceptés ; les appels vers notre serveur de test passent.
const googleCalls: { method: string; url: string; body: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://oauth2.googleapis.com/')) {
    return Response.json({ access_token: 'jeton-test', expires_in: 3600 });
  }
  if (url.startsWith('https://walletobjects.googleapis.com/')) {
    googleCalls.push({ method: init?.method ?? 'GET', url, body: String(init?.body ?? '') });
    return new Response('{}', { status: 200 });
  }
  return realFetch(input, init);
}) as typeof fetch;

await import('./setup-env.js');
const { config } = await import('../src/config.js');
const { closeDb } = await import('../src/db/index.js');
const { browser, csrfOf, startServer } = await import('./helpers.js');

let server: Awaited<ReturnType<typeof startServer>>;
let gerant: ReturnType<typeof browser>;
let token = '';
let customerId = '';
const PASSWORD = 'motdepasse-test-123';

function readZipEntry(zip: Buffer, entry: string): string {
  const file = path.join(dir, `pass-${crypto.randomUUID()}.pkpass`);
  fs.writeFileSync(file, zip);
  return execFileSync('unzip', ['-p', file, entry]).toString();
}

async function apple(method: string, route: string, options: { auth?: string; body?: object; headers?: Record<string, string> } = {}) {
  return realFetch(`${server.base}/apple${route}`, {
    method,
    headers: {
      ...(options.auth ? { authorization: `ApplePass ${options.auth}` } : {}),
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
}

before(async () => {
  assert.ok(config.apple.enabled && config.google.enabled, 'les faux certificats doivent activer Apple et Google');
  server = await startServer();
  gerant = browser(server.base, '10.1.0.1');
  await gerant.post('/inscription', { name: 'Fleuriste Flo', owner: 'Flo', email: 'flo@exemple.fr', password: PASSWORD });
  const slug = /\/c\/([a-z0-9-]+)/.exec((await gerant.get('/espace')).body)?.[1] ?? '';
  const enrolled = await browser(server.base, '10.1.0.2').post(`/c/${slug}`, { first_name: 'Nina', phone: '0612345678' });
  token = enrolled.location.split('/').pop() ?? '';
  customerId = /\/espace\/client\/([0-9a-f-]{36})/.exec((await gerant.get('/espace?q=Nina')).body)?.[1] ?? '';
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
  await closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Apple Wallet', () => {
  let authToken = '';
  let lastUpdated = '';
  const device = 'appareil-test-1';
  const passType = 'pass.test.akfid';

  test('la carte .pkpass est créée et signée', async () => {
    const res = await realFetch(`${server.base}/carte/${token}/apple.pkpass`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/vnd.apple.pkpass');
    const zip = Buffer.from(await res.arrayBuffer());
    const pass = JSON.parse(readZipEntry(zip, 'pass.json'));
    assert.equal(pass.serialNumber, token);
    assert.equal(pass.passTypeIdentifier, passType);
    assert.equal(pass.webServiceURL, 'https://akfid.test/apple');
    assert.equal(pass.storeCard.headerFields[0].value, 0);
    assert.match(pass.storeCard.headerFields[0].changeMessage, /%@/);
    authToken = pass.authenticationToken;
    assert.ok(authToken.length >= 16);
    const manifest = JSON.parse(readZipEntry(zip, 'manifest.json'));
    assert.ok(manifest['pass.json'] && manifest['icon.png']);
    assert.ok(readZipEntry(zip, 'signature').length > 0);
  });

  test("l'iPhone s'abonne aux mises à jour", async () => {
    const route = `/v1/devices/${device}/registrations/${passType}/${token}`;
    assert.equal((await apple('POST', route, { auth: authToken, body: { pushToken: 'push-1' } })).status, 201);
    assert.equal((await apple('POST', route, { auth: authToken, body: { pushToken: 'push-1' } })).status, 200);
    assert.equal((await apple('POST', route, { auth: 'mauvais', body: { pushToken: 'x' } })).status, 401);
    assert.equal((await apple('POST', `/v1/devices/${device}/registrations/pass.autre/${token}`, { auth: authToken, body: { pushToken: 'x' } })).status, 404);
  });

  test("l'iPhone récupère la liste de ses cartes, puis rien quand rien n'a changé", async () => {
    const res = await apple('GET', `/v1/devices/${device}/registrations/${passType}`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { serialNumbers: string[]; lastUpdated: string };
    assert.deepEqual(json.serialNumbers, [token]);
    lastUpdated = json.lastUpdated;
    assert.equal((await apple('GET', `/v1/devices/${device}/registrations/${passType}?passesUpdatedSince=${lastUpdated}`)).status, 204);
  });

  test("après un ajout de points, l'iPhone voit la carte modifiée et télécharge la nouvelle version", async () => {
    const page = await gerant.get(`/espace/client/${customerId}`);
    assert.match(page.body, /installée sur 1 appareil/);
    await gerant.post(`/espace/client/${customerId}/points`, { _csrf: csrfOf(page.body), kind: 'ajout', delta: 4 });

    const res = await apple('GET', `/v1/devices/${device}/registrations/${passType}?passesUpdatedSince=${lastUpdated}`);
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as { serialNumbers: string[] }).serialNumbers, [token]);

    const passRes = await apple('GET', `/v1/passes/${passType}/${token}`, { auth: authToken });
    assert.equal(passRes.status, 200);
    const pass = JSON.parse(readZipEntry(Buffer.from(await passRes.arrayBuffer()), 'pass.json'));
    assert.equal(pass.storeCard.headerFields[0].value, 4);
    assert.equal(pass.storeCard.primaryFields[0].value, '4 / 10');
    assert.equal(pass.storeCard.secondaryFields[1].value, 'Encore 6 pts');

    const lastModified = passRes.headers.get('last-modified') ?? '';
    assert.equal((await apple('GET', `/v1/passes/${passType}/${token}`, { auth: authToken, headers: { 'if-modified-since': lastModified } })).status, 304);
    assert.equal((await apple('GET', `/v1/passes/${passType}/${token}`, { auth: 'mauvais' })).status, 401);
  });

  test('la carte est retirée du téléphone', async () => {
    assert.equal((await apple('POST', '/v1/log', { body: { logs: ['test'] } })).status, 200);
    const route = `/v1/devices/${device}/registrations/${passType}/${token}`;
    assert.equal((await apple('DELETE', route, { auth: authToken })).status, 200);
    assert.equal((await apple('GET', `/v1/devices/${device}/registrations/${passType}`)).status, 204);
  });
});

describe('Google Wallet', () => {
  test('le lien « Ajouter à Google Wallet » contient une carte signée correcte', async () => {
    const res = await gerant.get(`/carte/${token}/google`);
    assert.equal(res.status, 302);
    assert.match(res.location, /^https:\/\/pay\.google\.com\/gp\/v\/save\//);
    const jwt = res.location.split('/').pop() ?? '';
    const [header, payload, signature] = jwt.split('.');
    assert.ok(
      crypto.verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), google.publicKey, Buffer.from(signature ?? '', 'base64url')),
      'signature valide',
    );
    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString());
    assert.equal(claims.aud, 'google');
    assert.equal(claims.typ, 'savetowallet');
    assert.deepEqual(claims.origins, ['https://akfid.test']);
    const object = claims.payload.loyaltyObjects[0];
    assert.equal(object.loyaltyPoints.balance.int, 4);
    assert.equal(object.classId, claims.payload.loyaltyClasses[0].id);
    assert.match(object.id, /^3388000000000000000\.client-/);
  });

  test('un ajout de points met à jour la carte Google', async () => {
    googleCalls.length = 0;
    const page = await gerant.get(`/espace/client/${customerId}`);
    await gerant.post(`/espace/client/${customerId}/points`, { _csrf: csrfOf(page.body), kind: 'ajout', delta: 3 });
    for (let i = 0; i < 50 && googleCalls.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    const call = googleCalls.find((c) => c.url.includes('/loyaltyObject/'));
    assert.ok(call, 'un PATCH loyaltyObject doit être envoyé');
    assert.equal(call.method, 'PATCH');
    const body = JSON.parse(call.body);
    assert.equal(body.loyaltyPoints.balance.int, 7);
    assert.match(body.textModulesData[0].body, /Encore 3 points/);
  });
});

describe('Offres dans Apple Wallet et Google Wallet', () => {
  test("l'offre apparaît sur la carte Apple (avec notification) et Google reçoit un message", async () => {
    const slug = /\/c\/([a-z0-9-]+)/.exec((await gerant.get('/espace')).body)?.[1] ?? '';
    const enrolled = await browser(server.base, '10.1.0.9').post(`/c/${slug}`, { first_name: 'Inès', phone: '0698765432', marketing: '1' });
    const offerToken = enrolled.location.split('/').pop() ?? '';
    googleCalls.length = 0;

    const page = await gerant.get('/espace/offres');
    const res = await gerant.post('/espace/offres', {
      _csrf: csrfOf(page.body),
      title: 'Croissant offert',
      body: 'Un croissant offert pour tout achat ce samedi.',
      target: 'tous',
      days: '7',
    });
    assert.match(res.location, /msg=offre&n=1$/, 'Nina n’a pas accepté les offres : seule Inès est concernée');
    const { deliveriesDone } = await import('../src/services/campaigns.js');
    await deliveriesDone();

    const message = googleCalls.find((c) => c.url.endsWith('/addMessage'));
    assert.ok(message, 'un message Google Wallet est envoyé');
    assert.ok(message.url.includes(`client-${offerToken}`));
    const sent = JSON.parse(message.body);
    assert.equal(sent.message.messageType, 'TEXT_AND_NOTIFY');
    assert.equal(sent.message.header, 'Croissant offert');
    assert.ok(!googleCalls.some((c) => c.url.includes(`client-${token}`) && c.url.endsWith('/addMessage')));

    const zip = Buffer.from(await (await realFetch(`${server.base}/carte/${offerToken}/apple.pkpass`)).arrayBuffer());
    const pass = JSON.parse(readZipEntry(zip, 'pass.json'));
    const info = pass.storeCard.auxiliaryFields.find((f: { key: string }) => f.key === 'info');
    assert.equal(info.label, 'OFFRE');
    assert.equal(info.value, 'Croissant offert');
    assert.equal(info.changeMessage, '%@', 'l’iPhone affiche une notification');
    assert.ok(pass.storeCard.backFields.some((f: { value: string }) => /croissant offert pour tout achat/.test(f.value)));
  });
});
