// Mises à jour en direct de la carte web du client (Server-Sent Events).
import type { Request, Response } from 'express';

export interface CardState {
  points: number;
  rewardPoints: number;
  rewardLabel: string;
  /** Offre en cours (null : aucune ; absente : inchangée). */
  offer?: { title: string; body: string } | null;
}

const listeners = new Map<string, Set<Response>>(); // lien de carte -> pages ouvertes

export function subscribe(token: string, req: Request, res: Response): void {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');

  let set = listeners.get(token);
  if (!set) {
    set = new Set();
    listeners.set(token, set);
  }
  set.add(res);

  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(heartbeat);
    set.delete(res);
    if (set.size === 0) listeners.delete(token);
  });
}

export function publish(token: string, state: CardState): void {
  for (const res of listeners.get(token) ?? []) res.write(`data: ${JSON.stringify(state)}\n\n`);
}
