// Outils communs aux tests : lancer le site sur un port libre et naviguer comme un navigateur.
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { initDb } from '../src/db/index.js';

export async function startServer() {
  await initDb();
  const server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Un « navigateur » minimal qui garde son cookie de session. */
export function browser(base: string, ip = '10.0.0.1') {
  let cookie = '';
  async function request(method: string, path: string, form?: Record<string, string | number>, extra: Record<string, string> = {}) {
    const response = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        'x-forwarded-for': ip,
        ...extra,
      },
      ...(form ? { body: new URLSearchParams(Object.entries(form).map(([k, v]): [string, string] => [k, String(v)])) } : {}),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0] ?? '';
      cookie = pair.endsWith('=') ? '' : pair;
    }
    const body = await response.text();
    return { status: response.status, location: response.headers.get('location') ?? '', body, headers: response.headers };
  }
  return {
    get: (path: string) => request('GET', path),
    post: (path: string, form: Record<string, string | number> = {}, headers: Record<string, string> = {}) =>
      request('POST', path, form, headers),
    hasSession: () => cookie !== '',
  };
}

export const csrfOf = (html: string) => /name="_csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
