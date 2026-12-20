// Pages publiques : accueil, connexion, inscription du client, carte en ligne.
import type { Customer, Merchant } from '../../repo/types.js';
import { icon, type IconName } from './icons.js';
import { turnstileField } from '../../lib/turnstile.js';
import type { Offer } from '../../repo/campaigns.js';
import { APP_NAME, dateFr, esc, flashBox, initial, layout, script, walletCard } from './layout.js';

const brand = () =>
  `<a class="site-brand" href="/"><span class="brand-mark" aria-hidden="true">${icon('wallet', 'ico sm')}</span>${esc(APP_NAME)}</a>`;

/** Carte d'exemple montrée sur la page d'accueil. */
const DEMO_MERCHANT: Merchant = {
  id: '',
  slug: '',
  name: 'Café des Arts',
  color: '#4f46e5',
  text_color: '#ffffff',
  reward_points: 10,
  reward_label: 'Un café offert',
  has_logo: false,
  status: 'actif',
  daily_cap: null,
  created_at: new Date(0),
  plan: null,
  billing_status: 'aucun',
  paid_until: null,
  stripe_customer_id: null,
  pos_mode: 'montant',
  pos_euros_per_point: 1,
  pos_points_per_visit: 1,
};

export function homePage(): string {
  const feature = (name: IconName, title: string, text: string) =>
    `<li class="feature"><span class="feature-ico">${icon(name)}</span><span><b>${title}</b><small>${text}</small></span></li>`;
  return layout({
    title: APP_NAME,
    installable: true,
    bodyClass: 'site',
    body: `<header class="site-head">${brand()}<a class="btn small" href="/connexion">Se connecter</a></header>
      <section class="hero">
        <p class="chip">${icon('sparkles', 'ico sm')}Sans application à télécharger</p>
        <h1>La carte de fidélité qui vit dans le téléphone de vos clients</h1>
        <p class="lead">Vos clients ajoutent leur carte à Apple Wallet ou Google Wallet en 10 secondes.
        Vous ajoutez les points depuis votre téléphone, leur carte se met à jour toute seule.</p>
        <div class="hero-actions">
          <a class="btn primary big" href="/inscription">Créer mon espace commerçant${icon('arrow')}</a>
          <a class="btn big ghost" href="/connexion">J’ai déjà un compte</a>
        </div>
        <div class="hero-card" aria-hidden="true">${walletCard(DEMO_MERCHANT, { first_name: 'Camille', points: 7 })}</div>
      </section>
      <ul class="features">
        ${feature('zap', 'Prêt en 5 minutes', 'Personnalisez votre carte, imprimez l’affiche QR, c’est parti.')}
        ${feature('phone', 'Rien à installer', 'Vos clients scannent, s’inscrivent et ajoutent la carte à leur Wallet.')}
        ${feature('bell', 'Toujours à jour', 'Chaque point ajouté apparaît aussitôt sur la carte, avec une notification.')}
        ${feature('shield', 'Données protégées', 'Hébergées en France et isolées pour chaque commerce.')}
      </ul>`,
  });
}

export function authPage(options: {
  mode: 'inscription' | 'connexion';
  error?: string;
  notice?: string;
  values?: { name?: string; email?: string };
}): string {
  const signup = options.mode === 'inscription';
  const values = options.values ?? {};
  return layout({
    title: signup ? 'Créer mon espace' : 'Connexion',
    installable: true,
    turnstile: true,
    bodyClass: 'site auth',
    body: `<header class="site-head">${brand()}</header>
      <section class="auth-card">
        <h1>${signup ? 'Créer mon espace commerçant' : 'Bon retour !'}</h1>
        <p class="muted">${signup ? 'Votre carte de fidélité prête en 5 minutes.' : 'Connectez-vous à votre espace commerçant.'}</p>
        ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
        ${options.notice ? `<p class="alert ok">${icon('check')}<span>${esc(options.notice)}</span></p>` : ''}
        <form method="post" class="form" action="${signup ? '/inscription' : '/connexion'}">
          ${
            signup
              ? `<label class="field">Nom du commerce<input name="name" required maxlength="60" value="${esc(values.name)}" placeholder="Boulangerie Martin" autocomplete="organization"></label>
                 <label class="field">Votre prénom<input name="owner" required maxlength="40" autocomplete="given-name"></label>`
              : ''
          }
          <label class="field">E-mail<input name="email" type="email" required autocomplete="email" inputmode="email" value="${esc(values.email)}" placeholder="vous@exemple.fr"></label>
          <label class="field">Mot de passe<input name="password" type="password" required minlength="${signup ? 10 : 1}"
            autocomplete="${signup ? 'new-password' : 'current-password'}" data-reveal></label>
          ${signup ? '<p class="muted small">10 caractères minimum.</p>' : '<a class="forgot" href="/mot-de-passe-oublie">Mot de passe oublié ?</a>'}
          ${turnstileField()}
          <button class="btn primary block big">${signup ? 'Créer mon espace' : 'Se connecter'}</button>
        </form>
        <p class="auth-switch">${
          signup
            ? 'Déjà inscrit ? <a href="/connexion">Se connecter</a>'
            : 'Pas encore de compte ? <a href="/inscription">Créer mon espace</a>'
        }</p>
      </section>`,
  });
}

/** Deuxième étape de la connexion : le code de l'application d'authentification. */
export function codePage(options: { error?: string }): string {
  return layout({
    title: 'Code de vérification',
    bodyClass: 'site auth',
    body: `<header class="site-head">${brand()}</header>
      <section class="auth-card">
        <span class="empty-ico">${icon('shield')}</span>
        <h1 class="center">Code de vérification</h1>
        <p class="muted center">Ouvrez votre application d’authentification et tapez le code à 6 chiffres affiché pour ${esc(APP_NAME)}.</p>
        ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
        <form method="post" action="/connexion/code" class="form">
          <label class="field">Code à 6 chiffres
            <input class="otp" name="code" required inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7"
              autocomplete="one-time-code" placeholder="123456" autofocus>
          </label>
          <button class="btn primary block big">Valider</button>
        </form>
        <p class="auth-switch">Téléphone perdu ? Contactez-nous pour réinitialiser la double vérification.<br>
          <a href="/connexion">Revenir à la connexion</a></p>
      </section>`,
  });
}

export function forgotPage(options: { sent?: boolean; error?: string; email?: string }): string {
  return layout({
    title: 'Mot de passe oublié',
    turnstile: !options.sent,
    bodyClass: 'site auth',
    body: `<header class="site-head">${brand()}</header>
      <section class="auth-card">
        <h1>Mot de passe oublié</h1>
        ${
          options.sent
            ? `<p class="alert ok">${icon('check')}<span>Si un compte existe avec cette adresse, un e-mail vient d’être envoyé.
                 Le lien est valable 1 heure. Pensez à regarder dans les indésirables.</span></p>
               <a class="btn block" href="/connexion">Revenir à la connexion</a>`
            : `<p class="muted">Indiquez votre adresse e-mail : vous recevrez un lien pour choisir un nouveau mot de passe.</p>
               ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
               <form method="post" action="/mot-de-passe-oublie" class="form">
                 <label class="field">E-mail<input name="email" type="email" required autocomplete="email" inputmode="email" value="${esc(options.email)}" placeholder="vous@exemple.fr"></label>
                 ${turnstileField()}
                 <button class="btn primary block big">Recevoir le lien</button>
               </form>
               <p class="auth-switch"><a href="/connexion">Revenir à la connexion</a></p>`
        }
      </section>`,
  });
}

export function resetPage(options: { error?: string }): string {
  return layout({
    title: 'Nouveau mot de passe',
    bodyClass: 'site auth',
    body: `<header class="site-head">${brand()}</header>
      <section class="auth-card">
        <h1>Nouveau mot de passe</h1>
        <p class="muted">Choisissez un mot de passe d’au moins 10 caractères. Vous serez déconnecté de tous vos appareils.</p>
        ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
        <form method="post" class="form">
          <label class="field">Nouveau mot de passe<input name="password" type="password" required minlength="10" autocomplete="new-password" data-reveal></label>
          <label class="field">Confirmez-le<input name="confirmation" type="password" required minlength="10" autocomplete="new-password"></label>
          <button class="btn primary block big">Enregistrer</button>
        </form>
      </section>`,
  });
}

export interface EnrollValues {
  first_name?: string;
  phone?: string;
  email?: string;
  marketing?: boolean;
}

const merchantMark = (merchant: Merchant, className: string) =>
  merchant.has_logo
    ? `<img class="${className}" src="/logo/${esc(merchant.slug)}.png" alt="">`
    : `<span class="${className}" aria-hidden="true">${initial(merchant.name)}</span>`;

export function enrollPage(options: { merchant: Merchant; error?: string; values?: EnrollValues }): string {
  const { merchant } = options;
  const values = options.values ?? {};
  return layout({
    title: `Carte de fidélité ${merchant.name}`,
    themeColor: merchant.color,
    bodyClass: 'public',
    turnstile: true,
    body: `<header class="public-head" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}">
        ${merchantMark(merchant, 'public-logo')}
        <h1>${esc(merchant.name)}</h1>
        <p>Votre carte de fidélité, directement dans votre téléphone</p>
        <span class="pill">${icon('gift', 'ico sm')}${merchant.reward_points} points = ${esc(merchant.reward_label)}</span>
      </header>
      <section class="sheet" style="--brand:${esc(merchant.color)};--brand-fg:${esc(merchant.text_color)}">
        <h2>Créer ma carte</h2>
        <p class="muted small">10 secondes, sans application à télécharger.</p>
        ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
        <form method="post" class="form">
          <label class="field">Prénom<input name="first_name" required maxlength="40" autocomplete="given-name" value="${esc(values.first_name)}"></label>
          <label class="field">Téléphone<input name="phone" type="tel" maxlength="20" autocomplete="tel" inputmode="tel" value="${esc(values.phone)}" placeholder="06 12 34 56 78"></label>
          <label class="field">E-mail<input name="email" type="email" maxlength="120" autocomplete="email" inputmode="email" value="${esc(values.email)}" placeholder="vous@exemple.fr"></label>
          <p class="muted small">Téléphone ou e-mail obligatoire.</p>
          <label class="check"><input type="checkbox" name="marketing" value="1" ${values.marketing ? 'checked' : ''}>
            <span>J’accepte de recevoir les offres de ${esc(merchant.name)} (facultatif)</span></label>
          ${turnstileField()}
          <button class="btn primary block big">${icon('wallet')}Créer ma carte</button>
          <p class="muted tiny">Vos données servent uniquement à gérer votre carte de fidélité chez ${esc(merchant.name)}.
          Vous pouvez demander leur suppression à tout moment auprès du commerce.</p>
        </form>
      </section>`,
  });
}

export function cardPage(options: {
  merchant: Merchant;
  customer: Customer;
  qrSvg: string;
  apple: boolean;
  google: boolean;
  offer?: Offer | null;
  flash?: string | null;
}): string {
  const { merchant, customer, offer } = options;
  const base = `/carte/${esc(customer.token)}`;
  const walletButtons = [
    options.apple &&
      `<a class="btn wallet" href="/carte/${esc(customer.token)}/apple.pkpass">${icon('wallet')}Ajouter à Apple Wallet</a>`,
    options.google &&
      `<a class="btn wallet" href="/carte/${esc(customer.token)}/google">${icon('wallet')}Ajouter à Google Wallet</a>`,
  ].filter(Boolean);

  return layout({
    title: `Ma carte ${merchant.name}`,
    themeColor: merchant.color,
    bodyClass: 'public card-body',
    scripts: [script('card.js')],
    installable: {
      manifest: `/carte/${customer.token}/manifest.webmanifest`,
      icon: `/logo/${merchant.slug}.png`,
      title: merchant.name,
    },
    body: `<section class="card-page" style="--brand:${esc(merchant.color)}">
        <p class="card-hello">Bonjour ${esc(customer.first_name)}</p>
        ${flashBox(options.flash ? { type: 'ok', text: options.flash } : null)}
        <div class="offer-banner" data-offer${offer ? '' : ' hidden'}>
          <span class="offer-ico">${icon('megaphone')}</span>
          <span><b data-offer-title>${esc(offer?.title)}</b><span data-offer-body>${esc(offer?.body)}</span>
          ${offer ? `<small>Jusqu’au ${esc(dateFr(offer.ends_at))}</small>` : ''}</span>
        </div>
        ${walletCard(merchant, customer)}
        <div class="wallet-buttons">
          ${walletButtons.join('')}
        </div>
        ${
          options.apple
            ? ''
            : `<div class="install card" data-install-ios hidden>
          <div class="card-title">${icon('phone')}<h2>Gardez votre carte sur l’iPhone</h2></div>
          <ol class="install-steps">
            <li><span class="step-num">1</span><span>Touchez ${icon('share', 'ico sm inline')} <b>Partager</b> en bas de Safari</span></li>
            <li><span class="step-num">2</span><span>Choisissez <b>Sur l’écran d’accueil</b></span></li>
            <li><span class="step-num">3</span><span>Touchez <b>Ajouter</b> : votre carte s’ouvre comme une application</span></li>
          </ol>
        </div>`
        }
        <div class="install card" data-install-android hidden>
          <div class="card-title">${icon('phone')}<h2>Gardez votre carte sur votre téléphone</h2></div>
          <p class="muted small">Ajoutez-la à l’écran d’accueil : elle s’ouvre comme une application et se met à jour toute seule.</p>
          <button type="button" class="btn primary block" data-install-button>${icon('plus')}Ajouter à l’écran d’accueil</button>
        </div>
        ${
          walletButtons.length
            ? ''
            : `<p class="notice" data-install-fallback>${icon('star', 'ico sm')}<span>Ajoutez cette page à vos favoris ou à votre écran d’accueil :
               elle se met à jour toute seule.</span></p>`
        }
        <div class="card show-code">
          <p class="muted small">Montrez ce code en caisse</p>
          <div class="qr">${options.qrSvg}</div>
          <p class="code big">${esc(customer.code)}</p>
        </div>
        <details class="card my-data">
          <summary>${icon('lock', 'ico sm')}Mes données</summary>
          <p class="muted small">${esc(merchant.name)} garde votre prénom${customer.phone ? ', votre téléphone' : ''}${customer.email ? ', votre e-mail' : ''}
          et vos points. Le téléphone et l’e-mail sont chiffrés. Sans passage pendant 3 ans, la carte est supprimée.</p>
          <a class="btn block" href="${base}/mes-donnees" download>${icon('download')}Télécharger mes données</a>
          <form method="post" action="${base}/offres" class="form">
            <input type="hidden" name="optin" value="${customer.marketing_optin ? '0' : '1'}">
            <p class="small">${customer.marketing_optin ? 'Vous recevez les offres de ce commerce.' : 'Vous ne recevez pas les offres de ce commerce.'}</p>
            <button class="btn block">${icon(customer.marketing_optin ? 'bell' : 'megaphone')}${customer.marketing_optin ? 'Ne plus recevoir les offres' : 'Recevoir les offres'}</button>
          </form>
          <form method="post" action="${base}/supprimer" class="form danger-form">
            <label class="check"><input type="checkbox" name="confirm" value="1" required> Je veux supprimer ma carte et mes points, définitivement</label>
            <button class="btn ghost-danger block">${icon('trash')}Supprimer ma carte</button>
          </form>
        </details>
      </section>
      <div class="toast" id="toast" role="status" aria-live="polite"></div>`,
  });
}

/** Page ouverte depuis le lien « ne plus recevoir les offres » d'un e-mail. */
export function consentPage(options: { merchant: Merchant; customer: Customer }): string {
  const { merchant, customer } = options;
  return layout({
    title: 'Offres',
    themeColor: merchant.color,
    bodyClass: 'site auth',
    body: `<section class="auth-card">
        <h1>Offres de ${esc(merchant.name)}</h1>
        <p class="muted">${customer.marketing_optin ? 'Vous recevez actuellement les offres de ce commerce.' : 'Vous ne recevez pas les offres de ce commerce.'}</p>
        <form method="post" action="/carte/${esc(customer.token)}/offres" class="form">
          <input type="hidden" name="optin" value="${customer.marketing_optin ? '0' : '1'}">
          <button class="btn ${customer.marketing_optin ? '' : 'primary '}block big">${customer.marketing_optin ? 'Ne plus recevoir les offres' : 'Recevoir les offres'}</button>
        </form>
        <p class="auth-switch"><a href="/carte/${esc(customer.token)}">Voir ma carte</a></p>
      </section>`,
  });
}
