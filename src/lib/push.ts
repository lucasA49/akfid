// Notifications sur le téléphone des commerçants qui utilisent l'application mobile.
// Envoyées par le service gratuit d'Expo (qui transmet à Apple et à Google).
// Aucune donnée de client n'est envoyée : seulement un court message pour le gérant.
import { config } from '../config.js';
import { withTenant } from '../db/index.js';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export const isExpoToken = (token: string) => /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/.test(token);

/** Prévient les gérants du commerce (alerte anti-fraude…). Ne bloque jamais : les erreurs sont notées. */
export async function notifyManagers(merchantId: string, message: { title: string; body: string }): Promise<number> {
  const devices = await withTenant(merchantId, (tx) =>
    tx.query<{ token: string }>(
      `select d.token from push_devices d join staff s on s.id = d.staff_id
       where s.role = 'gerant' and s.disabled_at is null`,
    ),
  );
  if (devices.length === 0) return 0;
  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(config.expoAccessToken ? { Authorization: `Bearer ${config.expoAccessToken}` } : {}),
      },
      body: JSON.stringify(devices.map((d) => ({ to: d.token, title: message.title, body: message.body, sound: 'default' }))),
      signal: AbortSignal.timeout(10_000),
    });
    const result = (await response.json().catch(() => ({}))) as { data?: { status?: string; details?: { error?: string } }[] };
    // Téléphone désinstallé ou notifications coupées : on l'oublie.
    const gone = devices.filter((_, i) => result.data?.[i]?.details?.error === 'DeviceNotRegistered').map((d) => d.token);
    if (gone.length > 0) {
      await withTenant(merchantId, (tx) => tx.query('delete from push_devices where token = any($1)', [gone]));
    }
    return devices.length - gone.length;
  } catch (error) {
    console.error('[Notifications]', (error as Error).message);
    return 0;
  }
}
