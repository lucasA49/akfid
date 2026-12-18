// Gabarit commun des pages HTML (rendues par le serveur, sans framework).
// Aucun script n'est écrit dans les pages : ils sont dans public/js, ce qui permet
// d'interdire au navigateur tout script injecté (Content-Security-Policy).
import { config } from '../../config.js';
import type { Customer, Merchant, Role } from '../../repo/types.js';

/** Change à chaque démarrage : les téléphones rechargent le style et les scripts après une mise à jour. */
export const ASSET_VERSION = Date.now().toString(36);
export const APP_NAME = config.appName;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);

export const asset = (file: string) => `/${file}?v=${ASSET_VERSION}`;
export const script = (file: string) => `<script src="${asset(`js/${file}`)}" defer></script>`;

export const dateFr = (date: Date | string) =>
  new Date(date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' });

export interface Flash {
  type: 'ok' | 'err';
  text: string;
}

/** Ce que voit le membre de l'équipe connecté. */
export interface Viewer {
  merchant: Merchant;
  role: Role;
  name: string;
  csrf: string;
}

/** Champ caché anti-falsification, obligatoire dans chaque formulaire de l'espace commerçant. */
export const csrfField = (viewer: Viewer) => `<input type="hidden" name="_csrf" value="${esc(viewer.csrf)}">`;

export function flashBox(flash: Flash | null | undefined): string {
  if (!flash) return '';
  return `<div class="alert ${flash.type}" role="status">${esc(flash.text)}</div>`;
}

export function layout(options: {
  title: string;
  body: string;
  viewer?: Viewer | null;
  themeColor?: string;
  bodyClass?: string;
  scripts?: string[];
  installable?: boolean;
}): string {
  const { title, body, viewer = null, themeColor = '#4f46e5', bodyClass = '', scripts = [], installable = false } = options;
  const gerant = viewer?.role === 'gerant';
  const nav = viewer
    ? `<header class="topbar">
        <a class="brand" href="/espace">${esc(viewer.merchant.name)}</a>
        <nav>
          <a href="/espace">Clients</a>
          <a href="/espace/scanner">Scanner</a>
          ${gerant ? '<a href="/espace/affiche">Affiche</a><a href="/espace/equipe">Équipe</a><a href="/espace/reglages">Réglages</a>' : ''}
          <form method="post" action="/deconnexion">${csrfField(viewer)}<button class="linklike">Déconnexion</button></form>
        </nav>
      </header>`
    : '';
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${esc(themeColor)}">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${asset('style.css')}">
${
  installable
    ? `<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-192.png">
<meta name="apple-mobile-web-app-title" content="${esc(APP_NAME)}">`
    : ''
}
</head>
<body class="${esc(bodyClass)}">
${nav}
<main>${body}</main>
${[script('app.js'), ...scripts].join('\n')}
</body>
</html>`;
}

export const rewardLine = (merchant: Merchant, customer: Pick<Customer, 'points'>) => {
  const remaining = merchant.reward_points - customer.points;
  return remaining <= 0
    ? `🎁 ${merchant.reward_label} disponible !`
    : `Encore ${remaining} pts → ${merchant.reward_label}`;
};

/** Aperçu de la carte, identique pour le client et le commerçant. */
export function walletCard(merchant: Merchant, customer: Pick<Customer, 'points' | 'first_name'>): string {
  const pct = Math.min(100, Math.round((customer.points / merchant.reward_points) * 100));
  return `<div class="wcard" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}"
    data-card data-reward-points="${merchant.reward_points}" data-reward-label="${esc(merchant.reward_label)}">
    <div class="wcard-head">
      ${merchant.has_logo ? `<img class="wcard-logo" src="/logo/${esc(merchant.slug)}.png" alt="">` : ''}
      <span class="wcard-name">${esc(merchant.name)}</span>
      <span class="wcard-pts"><small>POINTS</small><b data-points>${customer.points}</b></span>
    </div>
    <div class="wcard-goal"><small>MES POINTS</small><span data-progress-text>${customer.points} / ${merchant.reward_points}</span></div>
    <div class="wcard-bar"><i data-bar style="width:${pct}%"></i></div>
    <div class="wcard-foot">
      <span>${esc(customer.first_name)}</span>
      <span data-reward>${esc(rewardLine(merchant, customer))}</span>
    </div>
  </div>`;
}

export function messagePage(options: { title: string; text: string; viewer?: Viewer | null }): string {
  return layout({
    title: options.title,
    viewer: options.viewer ?? null,
    body: `<section class="panel narrow center"><h1>${esc(options.title)}</h1><p>${esc(options.text)}</p></section>`,
  });
}
