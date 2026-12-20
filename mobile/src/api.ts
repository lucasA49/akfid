// Dialogue avec le serveur AKFID (API /api/v1). Le jeton de connexion est gardé dans le coffre
// sécurisé du téléphone (Trousseau iOS / Keystore Android), jamais en clair.
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';

const TOKEN_KEY = 'akfid.jeton';
const SERVER_KEY = 'akfid.serveur';

const DEFAULT_SERVER = String((Constants.expoConfig?.extra as { serverUrl?: string } | undefined)?.serverUrl ?? '');

let token: string | null = null;
let server = DEFAULT_SERVER;

export async function loadSession(): Promise<boolean> {
  token = await SecureStore.getItemAsync(TOKEN_KEY);
  server = (await SecureStore.getItemAsync(SERVER_KEY)) ?? DEFAULT_SERVER;
  return token !== null;
}

export const serverUrl = () => server;

export async function setServer(url: string): Promise<void> {
  server = url.trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  await SecureStore.setItemAsync(SERVER_KEY, server);
}

export async function clearSession(): Promise<void> {
  token = null;
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

/** Le serveur a répondu avec une erreur (message en français, prêt à afficher). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Pas de réseau (ou serveur injoignable) : l'opération peut être mise en file d'attente. */
export class OfflineError extends Error {
  constructor() {
    super('Pas de connexion internet.');
  }
}

export async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${server}/api/v1${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new OfflineError();
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new ApiError(response.status, String(data.erreur ?? 'erreur'), String(data.message ?? 'Erreur du serveur.'), data);
  }
  return data as T;
}

// ---------- Formes des réponses ----------

export interface Me {
  personne: { nom: string; role: 'gerant' | 'vendeur' };
  commerce: {
    nom: string;
    couleur: string;
    couleur_texte: string;
    logo: string | null;
    recompense: { points: number; libelle: string };
    plafond_du_jour: number | null;
    caisse: boolean;
    essai_jours_restants: number | null;
    paiement_en_echec: boolean;
  };
  reste_aujourdhui: number | null;
}

export interface Client {
  id: string;
  code: string;
  prenom: string;
  points: number;
  recompense_disponible: boolean;
}

export interface HistoryLine {
  points: number;
  type: string;
  note: string | null;
  date: string;
  par: string | null;
}

export type OperationResult =
  | { statut: 'ok'; client: Client; points: number }
  | { statut: 'refuse'; raison: string; message: string; reste?: number };

// ---------- Appels ----------

export async function login(email: string, password: string, code?: string): Promise<void> {
  const data = await request<{ token: string }>('POST', '/connexion', { email, password, ...(code ? { code } : {}) });
  token = data.token;
  await SecureStore.setItemAsync(TOKEN_KEY, data.token);
}

export async function logout(): Promise<void> {
  await request('POST', '/deconnexion', {}).catch(() => undefined);
  await clearSession();
}

export const me = () => request<Me>('GET', '/moi');
export const searchClients = (q: string) => request<{ clients: Client[] }>('GET', `/clients?q=${encodeURIComponent(q)}`);
export const scan = (text: string) =>
  request<{ client: Client; historique: HistoryLine[] }>('GET', `/clients/scan?texte=${encodeURIComponent(text)}`);
export const waitForTicket = (client: string) =>
  request<{ statut: 'ajoute'; points: number; montant_centimes: number } | { statut: 'en_attente'; minutes: number }>(
    'POST',
    '/caisse',
    { client },
  );
export const registerDevice = (jeton: string) => request('POST', '/appareils', { jeton });
