// Pages du panel super-admin (le fondateur).
import type { AdminAuditEntry, AdminMerchant, AdminStats } from '../../repo/admin.js';
import { formatSecret } from '../../lib/totp.js';
import { icon } from './icons.js';
import { APP_NAME, dateFr, esc, flashBox, layout, type Flash } from './layout.js';

export interface ServiceStatus {
  label: string;
  ok: boolean;
  detail: string;
  warn?: boolean;
}

const head = (csrf?: string) => `<header class="site-head admin-head">
    <a class="site-brand" href="/admin"><span class="brand-mark" aria-hidden="true">${icon('shield', 'ico sm')}</span>${esc(APP_NAME)} · Admin</a>
    ${
      csrf
        ? `<form method="post" action="/admin/deconnexion"><input type="hidden" name="_csrf" value="${esc(csrf)}">
           <button class="icon-btn" aria-label="Déconnexion" title="Déconnexion">${icon('logout')}</button></form>`
        : ''
    }
  </header>`;

const adminLayout = (title: string, body: string) => layout({ title: `${title} · Admin`, bodyClass: 'site admin', body });

export function adminLoginPage(options: { error?: string; email?: string }): string {
  return adminLayout(
    'Connexion',
    `${head()}
    <section class="auth-card">
      <h1>Panel super-admin</h1>
      <p class="muted">Accès réservé. Chaque connexion est enregistrée.</p>
      ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
      <form method="post" action="/admin/connexion" class="form">
        <label class="field">E-mail<input name="email" type="email" required autocomplete="username" value="${esc(options.email)}"></label>
        <label class="field">Mot de passe<input name="password" type="password" required autocomplete="current-password" data-reveal></label>
        <button class="btn primary block big">Continuer</button>
      </form>
    </section>`,
  );
}

export function adminCodePage(options: { error?: string; setup?: { qrSvg: string; secret: string } }): string {
  return adminLayout(
    'Code',
    `${head()}
    <section class="auth-card">
      <span class="empty-ico">${icon('shield')}</span>
      <h1 class="center">${options.setup ? 'Activez la double vérification' : 'Code de vérification'}</h1>
      ${
        options.setup
          ? `<p class="muted center">Première connexion : scannez ce QR code avec votre application d’authentification
             (Mots de passe sur iPhone, Google Authenticator…), puis tapez le code affiché.</p>
             <div class="center"><div class="qr">${options.setup.qrSvg}</div>
             <p class="muted small">Clé : <span class="code secret">${esc(formatSecret(options.setup.secret))}</span></p></div>`
          : '<p class="muted center">Tapez le code à 6 chiffres de votre application d’authentification.</p>'
      }
      ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
      <form method="post" action="/admin/code" class="form">
        <label class="field">Code à 6 chiffres<input class="otp" name="code" required inputmode="numeric" pattern="[0-9 ]{6,7}"
          maxlength="7" autocomplete="one-time-code" placeholder="123456" autofocus></label>
        <button class="btn primary block big">Valider</button>
      </form>
    </section>`,
  );
}

const STATUS_LABELS = { essai: 'Essai', actif: 'Actif', suspendu: 'Suspendu' } as const;
const STATUS_CLASS = { essai: 'brand', actif: 'ok', suspendu: 'danger' } as const;

const BILLING_LABELS: Record<AdminMerchant['billing_status'], string> = {
  aucun: 'Sans Stripe',
  actif: 'Payé (Stripe)',
  impaye: 'Paiement en échec',
  annule: 'Arrêté',
};

function merchantCard(m: AdminMerchant, csrf: string): string {
  const field = `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
  const statusButton = (status: AdminMerchant['status'], label: string, cls = '') =>
    m.status === status
      ? ''
      : `<form method="post" action="/admin/commerces/${esc(m.id)}/statut">${field}
           <input type="hidden" name="status" value="${status}"><button class="btn small ${cls}">${label}</button></form>`;
  return `<li class="card admin-merchant${m.status === 'suspendu' ? ' off' : ''}">
    <div class="admin-merchant-head">
      <span class="list-main"><b>${esc(m.name)}</b><small>${esc(m.owner_name ?? '—')} · ${esc(m.owner_email ?? '—')}</small></span>
      <span class="badge ${STATUS_CLASS[m.status]}">${STATUS_LABELS[m.status]}</span>
    </div>
    <dl class="kv">
      <div><dt>Clients</dt><dd class="num">${m.customers}</dd></div>
      <div><dt>Équipe</dt><dd class="num">${m.staff}</dd></div>
      <div><dt>Points (30 j)</dt><dd class="num">${m.points_30d}</dd></div>
      <div><dt>Dernière activité</dt><dd>${m.last_activity ? esc(dateFr(m.last_activity)) : '—'}</dd></div>
      <div><dt>Inscrit le</dt><dd>${esc(dateFr(m.created_at))}</dd></div>
      <div><dt>Adresse</dt><dd>/c/${esc(m.slug)}</dd></div>
      <div><dt>Abonnement</dt><dd>${esc(BILLING_LABELS[m.billing_status])}${m.plan ? ` · ${m.plan === 'pro' ? 'Pro' : 'Starter'}` : ''}${
        m.paid_until ? ` · jusqu’au ${esc(dateFr(m.paid_until))}` : ''
      }</dd></div>
    </dl>
    <details class="more">
      <summary>Gérer</summary>
      <div class="admin-actions">
        ${statusButton('actif', 'Activer (payant)', 'primary')}
        ${statusButton('essai', 'Remettre en essai')}
        ${statusButton('suspendu', 'Suspendre', 'ghost-danger')}
        <form method="post" action="/admin/commerces/${esc(m.id)}/2fa">${field}
          <button class="btn small">Réinitialiser la double vérification du gérant</button></form>
      </div>
      <p class="muted tiny">Suspendre déconnecte toute l’équipe et bloque les nouvelles inscriptions de clients ; les données sont conservées.</p>
    </details>
  </li>`;
}

export function adminDashboard(options: {
  csrf: string;
  email: string;
  stats: AdminStats;
  merchants: AdminMerchant[];
  services: ServiceStatus[];
  flash: Flash | null;
}): string {
  const { stats } = options;
  const stat = (value: number, label: string) => `<div class="stat"><b class="num">${value}</b><small>${label}</small></div>`;
  return adminLayout(
    'Tableau de bord',
    `${head(options.csrf)}
    <header class="page-head"><p class="overline">${esc(options.email)}</p><h1>Plateforme</h1></header>
    ${flashBox(options.flash)}
    <section class="stats admin-stats">
      ${stat(stats.merchants, 'commerces')}${stat(stats.active, 'actifs (payants)')}${stat(stats.trial, 'en essai')}
      ${stat(stats.suspended, 'suspendus')}${stat(stats.customers, 'clients au total')}${stat(stats.points_7d, 'points (7 jours)')}
    </section>
    <section class="card">
      <div class="card-title">${icon('zap')}<h2>État des services</h2></div>
      <ul class="services">${options.services
        .map(
          (s) => `<li class="${s.ok ? (s.warn ? 'warn' : 'ok') : 'off'}">${icon(s.ok && !s.warn ? 'check' : 'alert', 'ico sm')}
            <span><b>${esc(s.label)}</b><small>${esc(s.detail)}</small></span></li>`,
        )
        .join('')}</ul>
    </section>
    <div class="section-head"><h2>Commerces</h2><a href="/admin/journal">${icon('clock', 'ico sm')}Journal d’audit</a></div>
    ${
      options.merchants.length
        ? `<ul class="admin-list">${options.merchants.map((m) => merchantCard(m, options.csrf)).join('')}</ul>`
        : '<p class="empty-state small">Aucun commerce pour l’instant.</p>'
    }`,
  );
}

const ACTION_LABELS: Record<string, string> = {
  connexion: 'Connexion',
  'commerce.creation': 'Création du commerce',
  'reglages.modification': 'Réglages modifiés',
  'equipe.ajout': 'Vendeur ajouté',
  'equipe.activer': 'Vendeur réactivé',
  'equipe.desactiver': 'Vendeur désactivé',
  'points.plafond': 'Plafond de points atteint',
  'mot_de_passe.demande': 'Mot de passe oublié (demande)',
  'mot_de_passe.modification': 'Mot de passe changé',
  'email.verification': 'E-mail confirmé',
  'securite.2fa_activation': 'Double vérification activée',
  'securite.2fa_desactivation': 'Double vérification désactivée',
  'admin.connexion': 'Connexion super-admin',
  'offre.envoi': 'Offre envoyée',
  'abonnement.actif': 'Abonnement payé',
  'abonnement.impaye': 'Paiement d’abonnement en échec',
  'abonnement.annule': 'Abonnement arrêté',
  'abonnement.paiement_ouvert': 'Page de paiement ouverte',
  'caisse.connexion': 'Caisse reliée',
  'caisse.deconnexion': 'Caisse déliée',
  'caisse.regle': 'Règle de caisse modifiée',
  'offre.arret': 'Offre arrêtée',
  'export.clients': 'Export des clients',
  'client.suppression': 'Carte supprimée (RGPD)',
  'client.offres_acceptees': 'Client : offres acceptées',
  'client.offres_refusees': 'Client : offres refusées',
  'rgpd.purge': 'Cartes inactives supprimées (3 ans)',
  'admin.statut': 'Statut changé par l’admin',
  'admin.reinitialisation_2fa': 'Double vérification réinitialisée par l’admin',
};

export function adminAuditPage(options: { csrf: string; entries: AdminAuditEntry[] }): string {
  return adminLayout(
    'Journal',
    `${head(options.csrf)}
    <a class="back" href="/admin">${icon('back')}Plateforme</a>
    <header class="page-head"><h1>Journal d’audit</h1>
      <p class="muted small">Les 200 dernières actions. Personne ne peut modifier ni effacer ce journal.</p></header>
    <ul class="list audit">${options.entries
      .map(
        (e) => `<li class="list-row"><span class="list-main"><b>${esc(ACTION_LABELS[e.action] ?? e.action)}</b>
          <small>${esc(e.merchant_name ?? 'Plateforme')} · ${esc(dateFr(e.created_at))}${e.ip ? ` · ${esc(e.ip)}` : ''}</small>
          ${e.details ? `<small class="details">${esc(JSON.stringify(e.details))}</small>` : ''}</span></li>`,
      )
      .join('')}</ul>`,
  );
}
