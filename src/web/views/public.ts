// Pages publiques : accueil, connexion, inscription du client, carte en ligne.
import type { Customer, Merchant } from '../../repo/types.js';
import { APP_NAME, esc, flashBox, layout, script, walletCard } from './layout.js';

export function homePage(): string {
  return layout({
    title: APP_NAME,
    installable: true,
    body: `<section class="hero">
      <p class="eyebrow">${esc(APP_NAME)}</p>
      <h1>La carte de fidélité qui vit dans le téléphone de vos clients</h1>
      <p>Vos clients ajoutent leur carte à Apple Wallet ou Google Wallet en 10 secondes, sans application à télécharger.
      Vous ajoutez les points depuis votre téléphone, leur carte se met à jour toute seule.</p>
      <div class="actions">
        <a class="btn primary" href="/inscription">Créer mon espace commerçant</a>
        <a class="btn" href="/connexion">Se connecter</a>
      </div>
    </section>`,
  });
}

export function authPage(options: {
  mode: 'inscription' | 'connexion';
  error?: string;
  values?: { name?: string; email?: string };
}): string {
  const signup = options.mode === 'inscription';
  const values = options.values ?? {};
  return layout({
    title: signup ? 'Créer mon espace' : 'Connexion',
    installable: true,
    body: `<section class="panel narrow">
      <h1>${signup ? 'Créer mon espace commerçant' : 'Connexion'}</h1>
      ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
      <form method="post" class="form">
        ${
          signup
            ? `<label>Nom du commerce<input name="name" required maxlength="60" value="${esc(values.name)}" placeholder="Boulangerie Martin"></label>
               <label>Votre prénom<input name="owner" required maxlength="40" autocomplete="given-name"></label>`
            : ''
        }
        <label>E-mail<input name="email" type="email" required autocomplete="email" value="${esc(values.email)}"></label>
        <label>Mot de passe<input name="password" type="password" required minlength="${signup ? 10 : 1}"
          autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
        ${signup ? '<p class="muted small">10 caractères minimum.</p>' : ''}
        <button class="btn primary">${signup ? 'Créer mon espace' : 'Se connecter'}</button>
      </form>
      <p class="muted">${
        signup
          ? 'Déjà inscrit ? <a href="/connexion">Se connecter</a>'
          : 'Pas encore de compte ? <a href="/inscription">Créer mon espace</a>'
      }</p>
    </section>`,
  });
}

export interface EnrollValues {
  first_name?: string;
  phone?: string;
  email?: string;
  marketing?: boolean;
}

export function enrollPage(options: { merchant: Merchant; error?: string; values?: EnrollValues }): string {
  const { merchant } = options;
  const values = options.values ?? {};
  return layout({
    title: `Carte de fidélité ${merchant.name}`,
    themeColor: merchant.color,
    bodyClass: 'public',
    body: `<header class="public-head" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}">
        ${merchant.has_logo ? `<img src="/logo/${esc(merchant.slug)}.png" alt="">` : ''}
        <h1>${esc(merchant.name)}</h1>
        <p>Votre carte de fidélité, directement dans votre téléphone</p>
        <span class="pill">🎁 ${merchant.reward_points} points = ${esc(merchant.reward_label)}</span>
      </header>
      <section class="panel narrow" style="--brand:${esc(merchant.color)};--brand-fg:${esc(merchant.text_color)}">
        ${flashBox(options.error ? { type: 'err', text: options.error } : null)}
        <form method="post" class="form">
          <label>Prénom *<input name="first_name" required maxlength="40" autocomplete="given-name" value="${esc(values.first_name)}"></label>
          <label>Téléphone<input name="phone" type="tel" maxlength="20" autocomplete="tel" value="${esc(values.phone)}"></label>
          <label>E-mail<input name="email" type="email" maxlength="120" autocomplete="email" value="${esc(values.email)}"></label>
          <p class="muted small">Téléphone ou e-mail obligatoire.</p>
          <label class="check"><input type="checkbox" name="marketing" value="1" ${values.marketing ? 'checked' : ''}>
            J'accepte de recevoir les offres de ${esc(merchant.name)} (facultatif)</label>
          <button class="btn primary">Créer ma carte</button>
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
}): string {
  const { merchant, customer } = options;
  const walletButtons = [
    options.apple && `<a class="btn wallet" href="/carte/${esc(customer.token)}/apple.pkpass">Ajouter à Apple Wallet</a>`,
    options.google && `<a class="btn wallet" href="/carte/${esc(customer.token)}/google">Ajouter à Google Wallet</a>`,
  ].filter(Boolean);

  return layout({
    title: `Ma carte ${merchant.name}`,
    themeColor: merchant.color,
    bodyClass: 'public',
    scripts: [script('card.js')],
    body: `<section class="card-page">
        ${walletCard(merchant, customer)}
        <div class="wallet-buttons">
          ${
            walletButtons.length
              ? walletButtons.join('')
              : `<p class="notice">Gardez cette page dans vos favoris : elle se met à jour toute seule.
                 <br><small>(Les boutons Apple Wallet et Google Wallet apparaîtront une fois les comptes configurés.)</small></p>`
          }
        </div>
        <div class="panel center">
          <p class="muted">Montrez ce code en caisse</p>
          <div class="qr">${options.qrSvg}</div>
          <p class="code big">${esc(customer.code)}</p>
        </div>
      </section>
      <div class="toast" id="toast" role="status" aria-live="polite"></div>`,
  });
}
