// Pages de l'espace commerçant (gérant et vendeurs).
import type { Customer, HistoryEntry, MerchantStats, Staff } from '../../repo/types.js';
import { csrfField, dateFr, esc, flashBox, layout, script, walletCard, type Flash, type Viewer } from './layout.js';

export function dashboardPage(options: {
  viewer: Viewer;
  customers: Customer[];
  query: string;
  stats: MerchantStats;
  enrollUrl: string;
}): string {
  const { viewer, customers, query, stats } = options;
  const list = customers.length
    ? `<ul class="clients">${customers
        .map(
          (c) => `<li><a href="/espace/client/${esc(c.id)}">
            <span><b>${esc(c.first_name)}</b><small>${esc(c.phone || c.email || '')} · ${esc(c.code)}</small></span>
            <span class="pts">${c.points} pts</span></a></li>`,
        )
        .join('')}</ul>`
    : `<p class="empty">${
        query ? 'Aucun client trouvé.' : 'Aucun client pour l’instant. Imprimez votre affiche QR et posez-la près de la caisse.'
      }</p>`;

  return layout({
    title: `Clients · ${viewer.merchant.name}`,
    viewer,
    installable: true,
    body: `<section class="stats">
        <div><b>${stats.customers}</b><small>clients</small></div>
        <div><b>${stats.points_today}</b><small>points donnés aujourd’hui</small></div>
        <div><b>${stats.rewards}</b><small>récompenses utilisées</small></div>
      </section>
      <a class="btn primary block big" href="/espace/scanner">📷 Scanner la carte d’un client</a>
      <form class="search" action="/espace" method="get">
        <input name="q" value="${esc(query)}" placeholder="Prénom, téléphone, e-mail ou code" aria-label="Rechercher un client">
        <button class="btn">Rechercher</button>
      </form>
      ${list}
      <section class="panel share">
        <h2>Inscription de vos clients</h2>
        <p>Vos clients s’inscrivent en scannant votre affiche, ou avec ce lien :</p>
        <p><a href="${esc(options.enrollUrl)}" target="_blank" rel="noopener"><code>${esc(options.enrollUrl)}</code></a></p>
        ${viewer.role === 'gerant' ? '<a class="btn" href="/espace/affiche">Imprimer l’affiche QR</a>' : ''}
      </section>`,
  });
}

const KIND_LABELS: Record<string, string> = { ajout: 'Ajout', recompense: 'Récompense utilisée', correction: 'Correction' };

export function customerPage(options: {
  viewer: Viewer;
  customer: Customer;
  history: HistoryEntry[];
  flash: Flash | null;
  appleDevices: number;
  cardQrSvg: string;
}): string {
  const { viewer, customer } = options;
  const merchant = viewer.merchant;
  const canRedeem = customer.points >= merchant.reward_points;
  const action = `/espace/client/${esc(customer.id)}/points`;
  const csrf = csrfField(viewer);
  return layout({
    title: `${customer.first_name} · ${merchant.name}`,
    viewer,
    body: `<a class="back" href="/espace">← Tous les clients</a>
      ${flashBox(options.flash)}
      <section class="panel">
        <div class="client-head">
          <h1>${esc(customer.first_name)}</h1>
          <span class="code">${esc(customer.code)}</span>
        </div>
        <p class="muted">${[customer.phone, customer.email].filter(Boolean).map(esc).join(' · ')}
          ${customer.marketing_optin ? ' · <span class="tag">accepte les offres</span>' : ''}</p>
        ${walletCard(merchant, customer)}
      </section>

      <section class="panel">
        <h2>Ajouter des points</h2>
        <form method="post" action="${action}" class="quick">
          ${csrf}
          <input type="hidden" name="kind" value="ajout">
          ${[1, 2, 5, 10].map((n) => `<button class="btn primary" name="delta" value="${n}">+${n}</button>`).join('')}
        </form>
        <form method="post" action="${action}" class="row">
          ${csrf}
          <input type="hidden" name="kind" value="ajout">
          <input type="number" name="delta" min="1" max="1000" required placeholder="Autre" aria-label="Nombre de points" inputmode="numeric">
          <input type="text" name="note" maxlength="80" placeholder="Note (ex : achat 25 €)" aria-label="Note">
          <button class="btn">Ajouter</button>
        </form>
      </section>

      <section class="panel">
        <h2>Récompense</h2>
        <form method="post" action="${action}">
          ${csrf}
          <input type="hidden" name="kind" value="recompense">
          <button class="btn ${canRedeem ? 'success' : ''} block" ${canRedeem ? '' : 'disabled'}>
            🎁 Utiliser : ${esc(merchant.reward_label)} (−${merchant.reward_points} pts)
          </button>
        </form>
        ${canRedeem ? '' : `<p class="muted small">Il manque ${merchant.reward_points - customer.points} points.</p>`}
        ${
          viewer.role === 'gerant'
            ? `<details>
          <summary>Corriger le solde</summary>
          <form method="post" action="${action}" class="row">
            ${csrf}
            <input type="hidden" name="kind" value="correction">
            <input type="number" name="delta" required placeholder="ex : -3" aria-label="Correction (positive ou négative)">
            <input type="text" name="note" maxlength="80" required placeholder="Raison" aria-label="Raison">
            <button class="btn">Corriger</button>
          </form>
        </details>`
            : ''
        }
      </section>

      <section class="panel">
        <h2>Téléphone du client</h2>
        <p class="muted">Apple Wallet : ${
          options.appleDevices
            ? `carte installée sur ${options.appleDevices} appareil${options.appleDevices > 1 ? 's' : ''}`
            : 'pas encore installée'
        }. Les cartes Google Wallet et la page web se mettent aussi à jour à chaque changement.</p>
        <details>
          <summary>Renvoyer la carte au client (nouveau téléphone…)</summary>
          <p class="muted small">Le client scanne ce QR code pour retrouver sa carte :</p>
          <div class="qr small">${options.cardQrSvg}</div>
        </details>
      </section>

      <section class="panel">
        <h2>Historique</h2>
        ${
          options.history.length
            ? `<ul class="history">${options.history
                .map(
                  (t) => `<li><span>${esc(KIND_LABELS[t.kind] ?? t.kind)}${t.note ? ` · ${esc(t.note)}` : ''}
                    <small>${esc(dateFr(t.created_at))}${t.staff_name ? ` · ${esc(t.staff_name)}` : ''}</small></span>
                    <b class="${t.delta > 0 ? 'plus' : 'minus'}">${t.delta > 0 ? '+' : ''}${t.delta}</b></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted">Aucun mouvement pour l’instant.</p>'
        }
      </section>`,
  });
}

export function scannerPage(viewer: Viewer): string {
  return layout({
    title: 'Scanner',
    viewer,
    scripts: ['<script src="/vendor/html5-qrcode.min.js" defer></script>', script('scanner.js')],
    body: `<section class="panel narrow center">
        <h1>Scanner une carte</h1>
        <div id="reader" class="reader"></div>
        <p class="muted small">Pointez la caméra vers le QR code de la carte du client.</p>
        <form class="search" action="/espace" method="get">
          <input name="q" placeholder="Ou tapez le code (ex : K7P2QX)" autocapitalize="characters" aria-label="Code client">
          <button class="btn">OK</button>
        </form>
      </section>`,
  });
}

export function settingsPage(viewer: Viewer, flash: Flash | null): string {
  const merchant = viewer.merchant;
  const preview = { first_name: 'Camille', points: Math.max(1, Math.floor(merchant.reward_points * 0.6)) };
  return layout({
    title: 'Réglages',
    viewer,
    scripts: [script('settings.js')],
    body: `<section class="panel narrow">
        <h1>Réglages de la carte</h1>
        ${flashBox(flash)}
        <div class="preview">${walletCard(merchant, preview)}</div>
        <form method="post" class="form" id="settings">
          ${csrfField(viewer)}
          <label>Nom du commerce<input name="name" required maxlength="60" value="${esc(merchant.name)}"></label>
          <div class="row">
            <label>Couleur de la carte<input type="color" name="color" value="${esc(merchant.color)}"></label>
            <label>Couleur du texte
              <select name="text_color">
                <option value="#ffffff" ${merchant.text_color === '#ffffff' ? 'selected' : ''}>Blanc</option>
                <option value="#111827" ${merchant.text_color === '#111827' ? 'selected' : ''}>Noir</option>
              </select>
            </label>
          </div>
          <label>Points pour obtenir la récompense<input type="number" name="reward_points" min="1" max="1000" required value="${merchant.reward_points}"></label>
          <label>Récompense<input name="reward_label" required maxlength="60" value="${esc(merchant.reward_label)}" placeholder="Un café offert"></label>
          <label>Logo (PNG, 1 Mo max)<input type="file" accept="image/png" id="logo-file"></label>
          <input type="hidden" name="logo_data" id="logo-data">
          ${
            merchant.has_logo
              ? '<label class="check"><input type="checkbox" name="remove_logo" value="1"> Supprimer le logo actuel</label>'
              : ''
          }
          <button class="btn primary">Enregistrer</button>
          <p class="muted small">Les cartes déjà installées chez vos clients seront mises à jour automatiquement.</p>
        </form>
      </section>`,
  });
}

export function teamPage(viewer: Viewer, staff: Staff[], flash: Flash | null): string {
  const csrf = csrfField(viewer);
  const rows = staff
    .map((s) => {
      const disabled = s.disabled_at !== null;
      const toggle =
        s.role === 'vendeur'
          ? `<form method="post" action="/espace/equipe/${esc(s.id)}/${disabled ? 'activer' : 'desactiver'}">
              ${csrf}<button class="btn small">${disabled ? 'Réactiver' : 'Désactiver'}</button></form>`
          : '';
      return `<li class="${disabled ? 'off' : ''}"><span><b>${esc(s.name)}</b>
          <small>${esc(s.email)} · ${s.role === 'gerant' ? 'Gérant' : 'Vendeur'}${disabled ? ' · désactivé' : ''}</small></span>${toggle}</li>`;
    })
    .join('');
  return layout({
    title: 'Équipe',
    viewer,
    body: `<section class="panel narrow">
        <h1>Équipe</h1>
        ${flashBox(flash)}
        <p class="muted small">Un vendeur peut chercher les clients, ajouter des points et valider une récompense.
        Il ne peut ni corriger un solde, ni changer les réglages, ni gérer l’équipe.</p>
        <ul class="team">${rows}</ul>
      </section>
      <section class="panel narrow">
        <h2>Ajouter un vendeur</h2>
        <form method="post" action="/espace/equipe" class="form">
          ${csrf}
          <label>Prénom<input name="name" required maxlength="40"></label>
          <label>E-mail<input name="email" type="email" required maxlength="120" autocomplete="off"></label>
          <label>Mot de passe provisoire<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
          <p class="muted small">10 caractères minimum. Donnez-le au vendeur de vive voix.</p>
          <button class="btn primary">Créer le compte</button>
        </form>
      </section>`,
  });
}

export function posterPage(viewer: Viewer, qrSvg: string, enrollUrl: string): string {
  const merchant = viewer.merchant;
  return layout({
    title: `Affiche · ${merchant.name}`,
    viewer,
    bodyClass: 'poster-body',
    body: `<div class="poster" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}">
        ${merchant.has_logo ? `<img class="poster-logo" src="/logo/${esc(merchant.slug)}.png" alt="">` : ''}
        <h1>${esc(merchant.name)}</h1>
        <p class="lead">Votre carte de fidélité, directement dans votre téléphone</p>
        <div class="qr">${qrSvg}</div>
        <p class="steps">1. Scannez &nbsp; 2. Inscrivez-vous &nbsp; 3. Cumulez des points</p>
        <p class="reward">🎁 ${merchant.reward_points} points = ${esc(merchant.reward_label)}</p>
        <p class="small">iPhone (Apple Wallet) et Android (Google Wallet)<br><span class="url">${esc(enrollUrl)}</span></p>
      </div>
      <p class="center no-print"><button class="btn primary" data-print>Imprimer l’affiche</button></p>`,
  });
}
