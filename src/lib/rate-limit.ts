// Limiteur simple en mémoire (protège la connexion et les formulaires publics).
// En production, Cloudflare ajoute une seconde protection devant le serveur.
const hits = new Map<string, number[]>();

/** Enregistre une tentative et renvoie true si la limite est dépassée. */
export function tooMany(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > max;
}

export function reset(key: string): void {
  hits.delete(key);
}

// Nettoyage régulier pour ne pas grossir indéfiniment.
setInterval(() => {
  const now = Date.now();
  for (const [key, times] of hits) if (times.every((t) => now - t > 3_600_000)) hits.delete(key);
}, 600_000).unref();
