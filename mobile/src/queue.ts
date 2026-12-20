// File d'attente hors ligne : un ajout de points fait sans réseau est gardé sur le téléphone,
// puis envoyé dès que la connexion revient. Chaque opération a un identifiant unique :
// le serveur ne la compte qu'une fois, même si elle est envoyée deux fois.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { ApiError, OfflineError, request, type OperationResult } from './api';

const QUEUE_KEY = 'akfid.file';
const REFUSED_KEY = 'akfid.refusees';

export interface PendingOperation {
  id: string;
  client: string; // code de la carte (ou texte scanné)
  prenom: string | null; // pour l'affichage seulement
  type: 'ajout' | 'recompense';
  points?: number;
  fait_le: string;
}

export interface RefusedOperation extends PendingOperation {
  message: string;
}

async function read<T>(key: string): Promise<T[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(key)) ?? '[]') as T[];
  } catch {
    return [];
  }
}
const write = (key: string, value: unknown[]) => AsyncStorage.setItem(key, JSON.stringify(value));

export const pending = () => read<PendingOperation>(QUEUE_KEY);
export const refused = () => read<RefusedOperation>(REFUSED_KEY);
export const clearRefused = () => write(REFUSED_KEY, []);
export const clearAll = async () => {
  await write(QUEUE_KEY, []);
  await write(REFUSED_KEY, []);
};

export function newOperation(input: Omit<PendingOperation, 'id' | 'fait_le'>): PendingOperation {
  return { ...input, id: Crypto.randomUUID(), fait_le: new Date().toISOString() };
}

const send = (op: PendingOperation) =>
  request<OperationResult>('POST', '/operations', {
    id: op.id,
    client: op.client,
    type: op.type,
    ...(op.points ? { points: op.points } : {}),
    fait_le: op.fait_le,
  });

/**
 * Envoie l'opération tout de suite. Sans réseau, elle est mise en file d'attente
 * (résultat « en_file ») et partira plus tard avec flush().
 */
export async function submit(op: PendingOperation): Promise<OperationResult | { statut: 'en_file' }> {
  try {
    return await send(op);
  } catch (error) {
    if (!(error instanceof OfflineError)) throw error;
    await write(QUEUE_KEY, [...(await pending()), op]);
    return { statut: 'en_file' };
  }
}

let flushing = false;

/** Envoie la file d'attente, dans l'ordre. Renvoie le nombre d'opérations encore en attente. */
export async function flush(): Promise<{ left: number; sent: number; refusedNow: number }> {
  if (flushing) return { left: (await pending()).length, sent: 0, refusedNow: 0 };
  flushing = true;
  let sent = 0;
  let refusedNow = 0;
  try {
    let queue = await pending();
    while (queue.length > 0) {
      const op = queue[0]!;
      try {
        const result = await send(op);
        if (result.statut === 'refuse') {
          await write(REFUSED_KEY, [...(await refused()), { ...op, message: result.message }]);
          refusedNow++;
        } else {
          sent++;
        }
      } catch (error) {
        if (error instanceof OfflineError) break; // toujours pas de réseau : on réessaiera
        if (error instanceof ApiError && (error.status === 401 || error.status === 402 || error.status === 403)) break;
        // Opération invalide (ne passera jamais) : on la met de côté avec le message du serveur.
        await write(REFUSED_KEY, [...(await refused()), { ...op, message: (error as Error).message }]);
        refusedNow++;
      }
      queue = queue.slice(1);
      await write(QUEUE_KEY, queue);
    }
    return { left: queue.length, sent, refusedNow };
  } finally {
    flushing = false;
  }
}
