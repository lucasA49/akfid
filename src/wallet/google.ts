// Google Wallet : lien « Ajouter à Google Wallet » et mise à jour des points via l'API.
//  - une « classe » de fidélité par commerce (nom, logo, couleur) ;
//  - un « objet » par client (prénom, points, QR code).
// Quand le commerçant ajoute des points, on modifie l'objet : la carte change dans le téléphone.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config } from '../config.js';
import type { Customer, Merchant } from '../repo/types.js';
import type { Offer } from '../repo/campaigns.js';

const G = config.google;
const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

let serviceAccount: ServiceAccount | undefined;
const account = (): ServiceAccount => {
  serviceAccount ??= JSON.parse(fs.readFileSync(G.serviceAccountFile, 'utf8')) as ServiceAccount;
  return serviceAccount;
};

const base64url = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

function signJwt(payload: object): string {
  const unsigned = `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url(payload)}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account().private_key);
  return `${unsigned}.${signature.toString('base64url')}`;
}

let cachedToken: { value: string; expires: number } | null = null;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const assertion = signJwt({
    iss: account().client_email,
    scope: 'https://www.googleapis.com/auth/wallet_object.issuer',
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  });
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!response.ok) throw new Error(`connexion Google refusée (${response.status}) : ${await response.text()}`);
  const json = (await response.json()) as { access_token: string; expires_in: number };
  cachedToken = { value: json.access_token, expires: Date.now() + json.expires_in * 1000 };
  return cachedToken.value;
}

async function callApi(method: string, path: string, body?: object): Promise<Response> {
  return fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export const classId = (merchant: Merchant) => `${G.issuerId}.marchand-${merchant.id}`;
export const objectId = (customer: Customer) => `${G.issuerId}.client-${customer.token}`;

export function loyaltyClass(merchant: Merchant) {
  return {
    id: classId(merchant),
    issuerName: merchant.name,
    programName: 'Carte de fidélité',
    programLogo: {
      sourceUri: { uri: `${config.baseUrl}/logo/${merchant.slug}.png` },
      contentDescription: { defaultValue: { language: 'fr-FR', value: merchant.name } },
    },
    hexBackgroundColor: merchant.color,
    countryCode: 'FR',
    reviewStatus: 'UNDER_REVIEW',
  };
}

export function loyaltyObject(merchant: Merchant, customer: Customer, offer: Offer | null = null) {
  const remaining = Math.max(0, merchant.reward_points - customer.points);
  return {
    id: objectId(customer),
    classId: classId(merchant),
    state: 'ACTIVE',
    accountId: customer.code,
    accountName: customer.first_name,
    loyaltyPoints: { label: 'Points', balance: { int: customer.points } },
    barcode: { type: 'QR_CODE', value: customer.code, alternateText: customer.code },
    textModulesData: [
      {
        id: 'recompense',
        header: 'Prochaine récompense',
        body:
          remaining === 0
            ? `Disponible : ${merchant.reward_label}`
            : `Encore ${remaining} points avant : ${merchant.reward_label}`,
      },
      ...(offer ? [{ id: 'offre', header: offer.title, body: offer.body }] : []),
    ],
    linksModuleData: {
      uris: [{ id: 'carte', uri: `${config.baseUrl}/carte/${customer.token}`, description: 'Ma carte en ligne' }],
    },
  };
}

/** Lien qui ouvre Google Wallet avec la carte prête à être ajoutée. */
export function saveUrl(merchant: Merchant, customer: Customer, offer: Offer | null = null): string {
  const jwt = signJwt({
    iss: account().client_email,
    aud: 'google',
    typ: 'savetowallet',
    iat: Math.floor(Date.now() / 1000),
    origins: [new URL(config.baseUrl).origin],
    payload: { loyaltyClasses: [loyaltyClass(merchant)], loyaltyObjects: [loyaltyObject(merchant, customer, offer)] },
  });
  return `https://pay.google.com/gp/v/save/${jwt}`;
}

/** Met à jour les points sur la carte Google Wallet du client (si elle a été ajoutée). */
export async function updateCustomer(merchant: Merchant, customer: Customer, offer: Offer | null = null): Promise<void> {
  if (!G.enabled) return;
  try {
    const object = loyaltyObject(merchant, customer, offer);
    const response = await callApi('PATCH', `/loyaltyObject/${encodeURIComponent(object.id)}`, {
      loyaltyPoints: object.loyaltyPoints,
      textModulesData: object.textModulesData,
    });
    if (response.status === 404) return; // carte pas (encore) ajoutée par le client
    if (!response.ok) console.error(`[Google Wallet] mise à jour refusée (${response.status}) :`, await response.text());
  } catch (error) {
    console.error('[Google Wallet]', (error as Error).message);
  }
}

/** Met à jour le nom, le logo et la couleur du commerce sur toutes ses cartes. */
export async function updateMerchant(merchant: Merchant): Promise<void> {
  if (!G.enabled) return;
  try {
    const { issuerName, programLogo, hexBackgroundColor } = loyaltyClass(merchant);
    const response = await callApi('PATCH', `/loyaltyClass/${encodeURIComponent(classId(merchant))}`, {
      issuerName,
      programLogo,
      hexBackgroundColor,
    });
    if (response.status === 404) return; // aucune carte encore ajoutée
    if (!response.ok) console.error(`[Google Wallet] classe refusée (${response.status}) :`, await response.text());
  } catch (error) {
    console.error('[Google Wallet]', (error as Error).message);
  }
}

/** Annonce une offre sur la carte Google Wallet du client, avec une notification sur le téléphone. */
export async function notifyOffer(customer: Customer, offer: Offer): Promise<void> {
  if (!G.enabled) return;
  try {
    const response = await callApi('POST', `/loyaltyObject/${encodeURIComponent(objectId(customer))}/addMessage`, {
      message: {
        id: `offre-${offer.id}`,
        header: offer.title,
        body: offer.body,
        messageType: 'TEXT_AND_NOTIFY',
        displayInterval: { end: { date: new Date(offer.ends_at).toISOString() } },
      },
    });
    if (response.status === 404) return;
    if (!response.ok) console.error(`[Google Wallet] offre refusée (${response.status}) :`, await response.text());
  } catch (error) {
    console.error('[Google Wallet]', (error as Error).message);
  }
}

/** La carte a été supprimée (droit à l'effacement) : elle devient inactive dans Google Wallet. */
export async function deactivateCustomer(customer: Customer): Promise<void> {
  if (!G.enabled) return;
  try {
    const response = await callApi('PATCH', `/loyaltyObject/${encodeURIComponent(objectId(customer))}`, { state: 'INACTIVE' });
    if (response.status !== 404 && !response.ok) console.error(`[Google Wallet] désactivation refusée (${response.status})`);
  } catch (error) {
    console.error('[Google Wallet]', (error as Error).message);
  }
}
