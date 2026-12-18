// Apple Wallet : création des cartes (.pkpass), service web appelé par les iPhone, push APNs.
//
// Quand le commerçant ajoute des points :
//  1. on envoie un push vide à Apple (APNs) pour chaque iPhone qui a la carte ;
//  2. l'iPhone demande quelles cartes ont changé (GET /apple/v1/devices/...) ;
//  3. il télécharge la nouvelle carte (GET /apple/v1/passes/...). Le champ « points »
//     a un changeMessage : le client voit une notification.
import fs from 'node:fs';
import crypto from 'node:crypto';
import http2 from 'node:http2';
import express, { type Request } from 'express';
import { PKPass } from 'passkit-generator';
import { config } from '../config.js';
import { withTenant, withoutTenant } from '../db/index.js';
import { loadCard } from '../services/cards.js';
import type { Customer, Merchant } from '../repo/types.js';
import type { Offer } from '../repo/campaigns.js';
import { hexToRgb, iconPng, isPng } from '../lib/png.js';

const A = config.apple;

interface Certificates {
  wwdr: Buffer;
  signerCert: Buffer;
  signerKey: Buffer;
  signerKeyPassphrase?: string;
}

let certificates: Certificates | undefined;
function getCertificates(): Certificates {
  certificates ??= {
    wwdr: fs.readFileSync(A.wwdrFile),
    signerCert: fs.readFileSync(A.certFile),
    signerKey: fs.readFileSync(A.keyFile),
    ...(A.keyPassphrase ? { signerKeyPassphrase: A.keyPassphrase } : {}),
  };
  return certificates;
}

const rgb = (hex: string) => `rgb(${hexToRgb(hex).join(', ')})`;

export function remainingText(merchant: Merchant, customer: Pick<Customer, 'points'>): string {
  const remaining = Math.max(0, merchant.reward_points - customer.points);
  return remaining === 0 ? 'Disponible !' : `Encore ${remaining} pts`;
}

const dateFr = (d: Date) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });

export function buildPass(merchant: Merchant, customer: Customer, logo: Buffer | null, offer: Offer | null): Buffer {
  const passJson = {
    formatVersion: 1,
    passTypeIdentifier: A.passTypeId,
    teamIdentifier: A.teamId,
    serialNumber: customer.token,
    authenticationToken: customer.auth_token,
    organizationName: merchant.name,
    description: `Carte de fidélité ${merchant.name}`,
    logoText: merchant.name,
    backgroundColor: rgb(merchant.color),
    foregroundColor: rgb(merchant.text_color),
    labelColor: rgb(merchant.text_color),
    // iOS n'accepte que le https pour les mises à jour automatiques.
    ...(config.https ? { webServiceURL: `${config.baseUrl}/apple` } : {}),
    barcodes: [
      { format: 'PKBarcodeFormatQR', message: customer.code, messageEncoding: 'iso-8859-1', altText: customer.code },
    ],
    storeCard: {
      headerFields: [
        { key: 'points', label: 'POINTS', value: customer.points, changeMessage: 'Vous avez maintenant %@ points' },
      ],
      primaryFields: [{ key: 'progress', label: 'MES POINTS', value: `${customer.points} / ${merchant.reward_points}` }],
      secondaryFields: [
        { key: 'member', label: 'MEMBRE', value: customer.first_name },
        {
          key: 'remaining',
          label: 'RÉCOMPENSE',
          value: remainingText(merchant, customer),
          textAlignment: 'PKTextAlignmentRight',
        },
      ],
      auxiliaryFields: [
        // Même clé avec ou sans offre : quand la valeur change, l'iPhone affiche une notification
        // avec le titre de l'offre (iOS ne prévient que pour un champ existant dont la valeur change).
        offer
          ? { key: 'info', label: 'OFFRE', value: offer.title, changeMessage: '%@' }
          : { key: 'info', label: 'À GAGNER', value: `${merchant.reward_label} (${merchant.reward_points} pts)`, changeMessage: '%@' },
      ],
      backFields: [
        ...(offer
          ? [{ key: 'offer-detail', label: offer.title, value: `${offer.body}\nValable jusqu’au ${dateFr(offer.ends_at)}.` }]
          : []),
        { key: 'code', label: 'Code client', value: customer.code },
        {
          key: 'how',
          label: 'Comment ça marche',
          value: `Présentez cette carte à chaque passage chez ${merchant.name}. Dès ${merchant.reward_points} points : ${merchant.reward_label}.`,
        },
        { key: 'web', label: 'Ma carte en ligne', value: `${config.baseUrl}/carte/${customer.token}` },
      ],
    },
  };

  const logoPng = logo && isPng(logo) ? logo : null;
  const icon = logoPng ?? iconPng(87, merchant.color);
  const files: Record<string, Buffer> = {
    'pass.json': Buffer.from(JSON.stringify(passJson)),
    'icon.png': icon,
    'icon@2x.png': icon,
  };
  if (logoPng) {
    files['logo.png'] = logoPng;
    files['logo@2x.png'] = logoPng;
  }
  return new PKPass(files, getCertificates()).getAsBuffer();
}

// ---------- Push APNs ----------

let apnsSession: http2.ClientHttp2Session | null = null;

function apns(): http2.ClientHttp2Session {
  if (apnsSession && !apnsSession.closed && !apnsSession.destroyed) return apnsSession;
  const { signerCert, signerKey, signerKeyPassphrase } = getCertificates();
  const session = http2.connect(`https://${A.apnsHost}`, {
    cert: signerCert,
    key: signerKey,
    ...(signerKeyPassphrase ? { passphrase: signerKeyPassphrase } : {}),
  });
  session.on('error', (error: NodeJS.ErrnoException) => {
    console.error('[APNs] connexion :', error.message || error.code);
    apnsSession = null;
  });
  session.on('goaway', () => {
    apnsSession = null;
  });
  session.unref();
  apnsSession = session;
  return session;
}

function sendPush(pushToken: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    let request: http2.ClientHttp2Stream;
    try {
      request = apns().request({
        ':method': 'POST',
        ':path': `/3/device/${pushToken}`,
        'apns-topic': A.passTypeId,
        'content-type': 'application/json',
      });
    } catch (error) {
      resolve({ status: 0, body: (error as Error).message });
      return;
    }
    let status = 0;
    let body = '';
    request.setEncoding('utf8');
    request.on('response', (headers) => {
      status = Number(headers[':status']);
    });
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => resolve({ status, body }));
    request.on('error', (error) => resolve({ status: 0, body: error.message }));
    request.setTimeout(10_000, () => {
      request.close();
      resolve({ status: 0, body: 'délai dépassé' });
    });
    request.end('{}');
  });
}

/** Prévient tous les iPhone qui ont cette carte qu'elle a changé. */
export async function notifyPassUpdated(merchantId: string, serial: string): Promise<void> {
  if (!A.enabled) return;
  const tokens = await withTenant(merchantId, (tx) =>
    tx.query<{ push_token: string }>('select distinct push_token from apple_registrations where serial = $1', [serial]),
  );
  for (const { push_token } of tokens) {
    const { status, body } = await sendPush(push_token);
    if (status === 410 || (status === 400 && body.includes('BadDeviceToken'))) {
      await withTenant(merchantId, (tx) =>
        tx.query('delete from apple_registrations where push_token = $1', [push_token]),
      );
    } else if (status !== 200) {
      console.error(`[APNs] échec (${status}) :`, body);
    }
  }
}

export async function appleDeviceCount(merchantId: string, serial: string): Promise<number> {
  const [row] = await withTenant(merchantId, (tx) =>
    tx.query<{ n: number }>('select count(*)::int as n from apple_registrations where serial = $1', [serial]),
  );
  return row?.n ?? 0;
}

// ---------- Service web appelé par les iPhone ----------

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function authorizedCard(req: Request<{ serial: string }>) {
  const card = await loadCard(req.params.serial, true);
  if (!card || !sameSecret(req.get('authorization') ?? '', `ApplePass ${card.customer.auth_token}`)) return null;
  return card;
}

export const appleRouter = express.Router();
appleRouter.use(express.json({ limit: '100kb' }));

appleRouter.param('passType', (req, res, next, passType: string) => {
  if (!A.enabled || passType !== A.passTypeId) {
    res.sendStatus(404);
    return;
  }
  next();
});

// Un iPhone s'abonne aux mises à jour d'une carte.
appleRouter.post('/v1/devices/:device/registrations/:passType/:serial', async (req, res) => {
  const card = await authorizedCard(req);
  if (!card) return void res.sendStatus(401);
  const pushToken: unknown = req.body?.pushToken;
  if (typeof pushToken !== 'string' || !pushToken || pushToken.length > 200) return void res.sendStatus(400);
  const created = await withTenant(card.merchant.id, async (tx) => {
    const rows = await tx.query(
      `insert into apple_registrations (device_id, serial, merchant_id, push_token) values ($1, $2, $3, $4)
       on conflict (device_id, serial) do update set push_token = excluded.push_token
       returning (xmax = 0) as inserted`,
      [req.params.device, card.customer.token, card.merchant.id, pushToken],
    );
    return Boolean((rows[0] as { inserted?: boolean } | undefined)?.inserted);
  });
  res.sendStatus(created ? 201 : 200);
});

// L'iPhone demande quelles cartes ont changé depuis sa dernière visite.
appleRouter.get('/v1/devices/:device/registrations/:passType', async (req, res) => {
  const since = Number(req.query.passesUpdatedSince) || 0;
  const rows = await withoutTenant((tx) =>
    tx.query<{ serial: string; updated_at: Date }>('select * from apple_updated_serials($1, $2)', [
      req.params.device,
      new Date(since),
    ]),
  );
  if (rows.length === 0) return void res.sendStatus(204);
  res.json({
    serialNumbers: rows.map((r) => r.serial),
    lastUpdated: String(Math.max(...rows.map((r) => new Date(r.updated_at).getTime()))),
  });
});

// L'iPhone télécharge la dernière version de la carte.
appleRouter.get('/v1/passes/:passType/:serial', async (req, res) => {
  const card = await authorizedCard(req);
  if (!card) return void res.sendStatus(401);
  const updatedAt = new Date(card.customer.updated_at).getTime();
  const since = Date.parse(req.get('if-modified-since') ?? '');
  if (since && Math.floor(updatedAt / 1000) * 1000 <= since) return void res.sendStatus(304);
  res
    .set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Last-Modified': new Date(updatedAt).toUTCString(),
    })
    .send(buildPass(card.merchant, card.customer, card.logo, card.offer));
});

// La carte a été supprimée du téléphone.
appleRouter.delete('/v1/devices/:device/registrations/:passType/:serial', async (req, res) => {
  const card = await authorizedCard(req);
  if (!card) return void res.sendStatus(401);
  await withTenant(card.merchant.id, (tx) =>
    tx.query('delete from apple_registrations where device_id = $1 and serial = $2', [
      req.params.device,
      card.customer.token,
    ]),
  );
  res.sendStatus(200);
});

// Journal d'erreurs envoyé par les iPhone.
appleRouter.post('/v1/log', (req, res) => {
  console.warn('[Apple Wallet]', req.body?.logs);
  res.sendStatus(200);
});
