// Gabarit commun des pages HTML (rendues par le serveur, sans framework).
// Aucun script n'est écrit dans les pages : ils sont dans public/js, ce qui permet
// d'interdire au navigateur tout script injecté (Content-Security-Policy).
import { config } from '../../config.js';
import type { Customer, Merchant, Role } from '../../repo/types.js';
import type { Access } from '../../services/billing.js';
import { TURNSTILE_SCRIPT, turnstileEnabled } from '../../lib/turnstile.js';
import { icon, type IconName } from './icons.js';

/** Change à chaque démarrage : les téléphones rechargent le style et les scripts après une mise à jour. */
export const ASSET_VERSION = Date.now().toString(36);
export const APP_NAME = config.appName;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);

export const asset = (file: string) => `/${file}?v=${ASSET_VERSION}`;
export const script = (file: string) => `<script src="${asset(`js/${file}`)}" defer></script>`;

export const dateFr = (date: Date | string) =>
  new Date(date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' });

/** Initiale affichée dans les pastilles (avatars). */
export const initial = (name: string) => esc((name.trim()[0] ?? '?').toUpperCase());

/** Teinte stable tirée du nom : chaque client garde la même couleur de pastille. */
export const hueOf = (text: string) => {
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.charCodeAt(0)) % 360;
  return hash;
};

export const avatar = (name: string, size: 'sm' | 'lg' = 'sm') =>
  `<span class="avatar ${size}" style="--h:${hueOf(name)}" aria-hidden="true">${initial(name)}</span>`;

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
  email: string;
  emailVerified: boolean;
  totpEnabled: boolean;
  /** État de l'abonnement (essai, impayé…). */
  access: Access;
}

/** Onglet de la barre de navigation à mettre en avant. */
export type Tab = 'clients' | 'scanner' | 'offres' | 'equipe' | 'reglages';

/** Champ caché anti-falsification, obligatoire dans chaque formulaire de l'espace commerçant. */
export const csrfField = (viewer: Viewer) => `<input type="hidden" name="_csrf" value="${esc(viewer.csrf)}">`;

/**
 * Message après une action. Une réussite glisse depuis le haut puis disparaît (animation CSS,
 * aucun script nécessaire) ; une erreur reste affichée là où elle s'est produite.
 */
export function flashBox(flash: Flash | null | undefined): string {
  if (!flash) return '';
  if (flash.type === 'ok') {
    return `<div class="toast-flash" role="status" data-flash>${icon('check')}<span>${esc(flash.text)}</span></div>`;
  }
  return `<div class="alert err" role="alert">${icon('alert')}<span>${esc(flash.text)}</span></div>`;
}

function tabBar(viewer: Viewer, active: Tab | undefined): string {
  const gerant = viewer.role === 'gerant';
  const tab = (id: Tab, href: string, name: IconName, label: string) =>
    `<a class="tab${active === id ? ' on' : ''}" href="${href}"${active === id ? ' aria-current="page"' : ''}>${icon(name)}<span>${label}</span></a>`;
  const scanner = `<a class="tab tab-scan${active === 'scanner' ? ' on' : ''}" href="/espace/scanner"${
    active === 'scanner' ? ' aria-current="page"' : ''
  }><span class="scan-bubble">${icon('scan')}</span><span>Scanner</span></a>`;
  const items = gerant
    ? [
        tab('clients', '/espace', 'users', 'Clients'),
        tab('offres', '/espace/offres', 'megaphone', 'Offres'),
        scanner,
        tab('equipe', '/espace/equipe', 'team', 'Équipe'),
        tab('reglages', '/espace/reglages', 'settings', 'Réglages'),
      ]
    : [tab('clients', '/espace', 'users', 'Clients'), scanner];
  return `<nav class="tabbar${gerant ? '' : ' few'}" aria-label="Navigation principale">${items.join('')}</nav>`;
}

function appBar(viewer: Viewer): string {
  const merchant = viewer.merchant;
  const mark = merchant.has_logo
    ? `<img class="appbar-logo" src="/logo/${esc(merchant.slug)}.png" alt="">`
    : `<span class="appbar-logo" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}" aria-hidden="true">${initial(merchant.name)}</span>`;
  return `<header class="appbar">
      <a class="appbar-brand" href="/espace">${mark}<span><b>${esc(merchant.name)}</b><small>${esc(viewer.name)} · ${
        viewer.role === 'gerant' ? 'Gérant' : 'Vendeur'
      }</small></span></a>
      <div class="appbar-actions">
        <a class="icon-btn${viewer.totpEnabled ? '' : ' dot'}" href="/espace/securite" aria-label="Mon compte et sécurité" title="Mon compte">${icon('shield')}</a>
        <form method="post" action="/deconnexion">${csrfField(viewer)}<button class="icon-btn" aria-label="Déconnexion" title="Déconnexion">${icon('logout')}</button></form>
      </div>
    </header>`;
}

export function layout(options: {
  title: string;
  body: string;
  viewer?: Viewer | null;
  active?: Tab;
  themeColor?: string;
  bodyClass?: string;
  scripts?: string[];
  /** Ajoute l'espace commerçant (ou la carte du client) à l'écran d'accueil. */
  installable?: boolean | { manifest: string; icon: string; title: string };
  /** Formulaire public protégé par Cloudflare Turnstile (s'il est configuré). */
  turnstile?: boolean;
}): string {
  const { title, body, viewer = null, active, themeColor, bodyClass = '', scripts = [], installable = false } = options;
  const install =
    installable === true ? { manifest: '/manifest.webmanifest', icon: '/icon-192.png', title: APP_NAME } : installable || null;
  const extraScripts =
    options.turnstile && turnstileEnabled() ? [`<script src="${TURNSTILE_SCRIPT}" async defer></script>`] : [];
  const classes = [viewer ? 'in-app' : '', bodyClass].filter(Boolean).join(' ');
  const theme = themeColor
    ? `<meta name="theme-color" content="${esc(themeColor)}">`
    : `<meta name="theme-color" content="#f5f6fa" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0d12" media="(prefers-color-scheme: dark)">`;
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${theme}
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<link rel="icon" type="image/png" href="/icon-192.png">
<link rel="stylesheet" href="${asset('style.css')}">
${
  install
    ? `<link rel="manifest" href="${esc(install.manifest)}">
<link rel="apple-touch-icon" href="${esc(install.icon)}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="${esc(install.title)}">`
    : ''
}
</head>
<body${classes ? ` class="${esc(classes)}"` : ''}>
${viewer ? appBar(viewer) : ''}
<main>${body}</main>
${viewer ? tabBar(viewer, active) : ''}
${[script('app.js'), ...scripts, ...extraScripts].join('\n')}
</body>
</html>`;
}

export const rewardLine = (merchant: Merchant, customer: Pick<Customer, 'points'>) => {
  const remaining = merchant.reward_points - customer.points;
  return remaining <= 0
    ? `${merchant.reward_label} : disponible !`
    : `Encore ${remaining} pt${remaining > 1 ? 's' : ''} · ${merchant.reward_label}`;
};

/** Au-delà de ce seuil, la progression s'affiche en barre plutôt qu'en tampons. */
export const MAX_STAMPS = 12;

/** Aperçu de la carte, identique pour le client et le commerçant. */
export function walletCard(merchant: Merchant, customer: Pick<Customer, 'points' | 'first_name'>): string {
  const pct = Math.min(100, Math.round((customer.points / merchant.reward_points) * 100));
  const ready = customer.points >= merchant.reward_points;
  const progress =
    merchant.reward_points <= MAX_STAMPS
      ? `<div class="stamps" data-stamps>${Array.from(
          { length: merchant.reward_points },
          (_, i) => `<i class="${i < customer.points ? 'on' : ''}"></i>`,
        ).join('')}</div>`
      : `<div class="wcard-bar"><i data-bar style="width:${pct}%"></i></div>`;
  return `<div class="wcard${ready ? ' ready' : ''}" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}"
    data-card data-reward-points="${merchant.reward_points}" data-reward-label="${esc(merchant.reward_label)}">
    <div class="wcard-head">
      ${
        merchant.has_logo
          ? `<img class="wcard-logo" src="/logo/${esc(merchant.slug)}.png" alt="">`
          : `<span class="wcard-logo" aria-hidden="true">${initial(merchant.name)}</span>`
      }
      <span class="wcard-name">${esc(merchant.name)}</span>
      <span class="wcard-pts"><small>POINTS</small><b data-points>${customer.points}</b></span>
    </div>
    <div class="wcard-goal"><small>PROGRESSION</small><span data-progress-text>${customer.points} / ${merchant.reward_points}</span></div>
    ${progress}
    <div class="wcard-foot">
      <span>${esc(customer.first_name)}</span>
      <span class="wcard-reward">${icon('gift', 'ico sm')}<span data-reward>${esc(rewardLine(merchant, customer))}</span></span>
    </div>
  </div>`;
}

export function messagePage(options: { title: string; text: string; viewer?: Viewer | null; ok?: boolean }): string {
  return layout({
    title: options.title,
    viewer: options.viewer ?? null,
    body: `<section class="empty-state">
        <span class="empty-ico${options.ok ? ' ok' : ''}">${icon(options.ok ? 'check' : 'alert')}</span>
        <h1>${esc(options.title)}</h1>
        <p class="muted">${esc(options.text)}</p>
        <a class="btn" href="${options.viewer ? '/espace' : '/'}">${icon('back')}Retour</a>
      </section>`,
  });
}
