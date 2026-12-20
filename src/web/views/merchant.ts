// Pages de l'espace commerçant (gérant et vendeurs).
import type { Customer, HistoryEntry, MerchantStats, Staff, StaffToday } from '../../repo/types.js';
import type { Campaign } from '../../repo/campaigns.js';
import type { Insights } from '../../repo/stats.js';
import { formatSecret } from '../../lib/totp.js';
import { config } from '../../config.js';
import type { Plan, PosProvider } from '../../repo/types.js';
import { PLANS } from '../../services/billing.js';
import { POS_PROVIDERS, providerEnabled, type PosConnection } from '../../services/pos.js';
import { icon } from './icons.js';
import {
  avatar,
  csrfField,
  dateFr,
  esc,
  flashBox,
  layout,
  script,
  walletCard,
  type Flash,
  type Viewer,
} from './layout.js';

const plural = (n: number, word: string) => `${n} ${word}${Math.abs(n) > 1 ? 's' : ''}`;

function greeting(): string {
  const hour = Number(new Date().toLocaleString('fr-FR', { hour: 'numeric', hour12: false, timeZone: 'Europe/Paris' }));
  return hour >= 18 || hour < 5 ? 'Bonsoir' : 'Bonjour';
}

export function dashboardPage(options: {
  viewer: Viewer;
  customers: Customer[];
  query: string;
  stats: MerchantStats;
  enrollUrl: string;
  /** Vendeurs qui ont buté sur le plafond aujourd'hui (visible par le gérant). */
  capAlerts?: { name: string; attempts: number }[];
  flash?: Flash | null;
}): string {
  const { viewer, customers, query, stats } = options;
  const alerts = [
    ...(options.capAlerts ?? []).map(
      (a) => `<a class="banner warn" href="/espace/equipe">${icon('alert')}<span><b>${esc(a.name)}</b> a atteint son plafond de points aujourd’hui
        (${plural(a.attempts, 'ajout refusé')}). Vérifiez que tout est normal.</span>${icon('chevron', 'ico chevron')}</a>`,
    ),
    viewer.role === 'gerant' && viewer.access.unpaid
      ? `<a class="banner warn" href="/espace/abonnement">${icon('card')}<span>Le dernier paiement de votre abonnement a échoué.
          Mettez à jour votre moyen de paiement.</span>${icon('chevron', 'ico chevron')}</a>`
      : '',
    viewer.role === 'gerant' && viewer.access.trialDaysLeft !== null && viewer.access.trialDaysLeft <= 7
      ? `<a class="banner" href="/espace/abonnement">${icon('clock')}<span>Essai gratuit : ${plural(viewer.access.trialDaysLeft, 'jour')}
          restant${viewer.access.trialDaysLeft > 1 ? 's' : ''}. Choisissez votre formule.</span>${icon('chevron', 'ico chevron')}</a>`
      : '',
    viewer.role === 'gerant' && !viewer.emailVerified
      ? `<div class="banner">${icon('mail')}<span>Confirmez votre adresse e-mail : elle sert si vous oubliez votre mot de passe.</span>
          <form method="post" action="/espace/securite/email">${csrfField(viewer)}<button class="btn small">Renvoyer</button></form></div>`
      : '',
  ].join('');
  const merchant = viewer.merchant;
  const list = customers.length
    ? `<ul class="list">${customers
        .map((c) => {
          const ready = c.points >= merchant.reward_points;
          const pct = Math.min(100, Math.round((c.points / merchant.reward_points) * 100));
          return `<li><a class="list-row" href="/espace/client/${esc(c.id)}">
            ${avatar(c.first_name)}
            <span class="list-main"><b>${esc(c.first_name)}</b><small>${esc(c.phone || c.email || '')} · ${esc(c.code)}</small></span>
            <span class="list-side">
              ${ready ? `<span class="badge ok">${icon('gift', 'ico sm')}Prêt</span>` : `<b class="num">${c.points} pts</b>`}
              <span class="mini-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
            </span>
            ${icon('chevron', 'ico chevron')}
          </a></li>`;
        })
        .join('')}</ul>`
    : query
      ? `<div class="empty-state small"><span class="empty-ico">${icon('search')}</span><p>Aucun client trouvé.</p>
         <a class="btn" href="/espace">Voir tous les clients</a></div>`
      : `<div class="empty-state small"><span class="empty-ico">${icon('users')}</span>
         <p><b>Aucun client pour l’instant.</b></p>
         <p class="muted small">Imprimez votre affiche QR et posez-la près de la caisse : vos clients s’inscrivent en 10 secondes.</p></div>`;

  return layout({
    title: `Clients · ${merchant.name}`,
    viewer,
    active: 'clients',
    installable: true,
    body: `<header class="page-head">
        <p class="overline">${greeting()} ${esc(viewer.name)}</p>
        <h1>Vos clients</h1>
      </header>
      ${flashBox(options.flash)}
      ${alerts}
      <section class="stats">
        <div class="stat">${icon('users', 'ico stat-ico')}<b class="num">${stats.customers}</b><small>clients</small></div>
        <div class="stat">${icon('trending', 'ico stat-ico')}<b class="num">${stats.points_today}</b><small>points aujourd’hui</small></div>
        <div class="stat">${icon('gift', 'ico stat-ico')}<b class="num">${stats.rewards}</b><small>récompenses</small></div>
      </section>
      ${viewer.role === 'gerant' ? `<a class="stats-link" href="/espace/statistiques">${icon('chart', 'ico sm')}Voir les statistiques détaillées${icon('chevron', 'ico sm')}</a>` : ''}
      <a class="scan-cta" href="/espace/scanner">
        <span class="scan-cta-ico">${icon('scan')}</span>
        <span><b>Scanner une carte</b><small>Ajoutez des points en 2 secondes</small></span>
        ${icon('arrow', 'ico')}
      </a>
      <form class="searchbar" action="/espace" method="get" role="search">
        ${icon('search')}
        <input type="search" name="q" value="${esc(query)}" placeholder="Prénom, téléphone, e-mail ou code"
          aria-label="Rechercher un client" enterkeyhint="search" autocomplete="off">
        <button class="sr-only">Rechercher</button>
      </form>
      ${query ? `<p class="list-caption">Résultats pour « ${esc(query)} » · <a href="/espace">Effacer</a></p>` : ''}
      ${list}
      <section class="card share">
        <div class="card-title">${icon('link')}<h2>Inscription de vos clients</h2></div>
        <p class="muted small">Vos clients s’inscrivent en scannant votre affiche, ou avec ce lien :</p>
        <div class="copy-field">
          <a href="${esc(options.enrollUrl)}" target="_blank" rel="noopener">${esc(options.enrollUrl)}</a>
          <button type="button" class="icon-btn" data-copy="${esc(options.enrollUrl)}" aria-label="Copier le lien">${icon('copy')}</button>
        </div>
        ${viewer.role === 'gerant' ? `<a class="btn block" href="/espace/affiche">${icon('printer')}Imprimer l’affiche QR</a>` : ''}
      </section>`,
  });
}

const KIND_LABELS: Record<string, string> = {
  ajout: 'Points ajoutés',
  recompense: 'Récompense utilisée',
  correction: 'Correction',
  caisse: 'Points du ticket de caisse',
};
const KIND_ICONS = { ajout: 'plus', recompense: 'gift', correction: 'pencil', caisse: 'receipt' } as const;

/** La règle de calcul des points de caisse, en clair. */
const posRuleText = (viewer: Viewer) => {
  const m = viewer.merchant;
  return m.pos_mode === 'passage'
    ? `${plural(m.pos_points_per_visit, 'point')} par passage payé`
    : `1 point par ${m.pos_euros_per_point} € dépensé${m.pos_euros_per_point > 1 ? 's' : ''}`;
};

export function customerPage(options: {
  viewer: Viewer;
  customer: Customer;
  history: HistoryEntry[];
  flash: Flash | null;
  appleDevices: number;
  cardQrSvg: string;
  /** Une caisse est reliée : bouton « Points du ticket de caisse ». */
  pos?: boolean;
}): string {
  const { viewer, customer } = options;
  const merchant = viewer.merchant;
  const canRedeem = customer.points >= merchant.reward_points;
  const missing = merchant.reward_points - customer.points;
  const action = `/espace/client/${esc(customer.id)}/points`;
  const csrf = csrfField(viewer);
  const contacts = [
    customer.phone && `<a href="tel:${esc(customer.phone)}">${icon('call', 'ico sm')}${esc(customer.phone)}</a>`,
    customer.email && `<a href="mailto:${esc(customer.email)}">${icon('mail', 'ico sm')}${esc(customer.email)}</a>`,
  ].filter(Boolean);

  return layout({
    title: `${customer.first_name} · ${merchant.name}`,
    viewer,
    active: 'clients',
    body: `<a class="back" href="/espace">${icon('back')}Clients</a>
      ${flashBox(options.flash)}
      <header class="client-head">
        ${avatar(customer.first_name, 'lg')}
        <div>
          <h1>${esc(customer.first_name)}</h1>
          <p class="client-meta"><span class="code">${esc(customer.code)}</span>${
            customer.marketing_optin ? `<span class="badge">${icon('bell', 'ico sm')}Accepte les offres</span>` : ''
          }</p>
        </div>
      </header>
      ${contacts.length ? `<p class="contacts">${contacts.join('')}</p>` : ''}
      ${walletCard(merchant, customer)}
      ${
        options.pos
          ? `<section class="card pos-ticket">
        <div class="card-title">${icon('receipt')}<h2>Ticket de caisse</h2></div>
        <p class="muted small">Encaissez le client sur votre caisse : ses points sont calculés sur le montant payé
        (${esc(posRuleText(viewer))}).</p>
        <form method="post" action="/espace/client/${esc(customer.id)}/caisse" data-haptic>
          ${csrf}<button class="btn primary block big">${icon('receipt')}Points du ticket de caisse</button>
        </form>
      </section>`
          : ''
      }

      <section class="card">
        <div class="card-title">${icon('plus')}<h2>${options.pos ? 'Ou ajouter à la main' : 'Ajouter des points'}</h2></div>
        <form method="post" action="${action}" class="quick" data-haptic>
          ${csrf}
          <input type="hidden" name="kind" value="ajout">
          ${[1, 2, 5, 10]
            .map((n) => `<button class="quick-btn" name="delta" value="${n}" aria-label="Ajouter ${plural(n, 'point')}">+${n}</button>`)
            .join('')}
        </form>
        <details class="more">
          <summary>Autre nombre ou ajouter une note</summary>
          <form method="post" action="${action}" class="form" data-haptic>
            ${csrf}
            <input type="hidden" name="kind" value="ajout">
            <div class="row">
              <label class="field grow">Points<input type="number" name="delta" min="1" max="1000" required placeholder="ex : 3" inputmode="numeric"></label>
              <label class="field grow2">Note (facultatif)<input type="text" name="note" maxlength="80" placeholder="ex : achat 25 €"></label>
            </div>
            <button class="btn primary block">${icon('plus')}Ajouter</button>
          </form>
        </details>
      </section>

      <section class="card reward${canRedeem ? ' is-ready' : ''}">
        <div class="card-title">${icon('gift')}<h2>Récompense</h2></div>
        <p class="reward-label">${esc(merchant.reward_label)} <span class="muted small">· ${merchant.reward_points} pts</span></p>
        ${
          canRedeem
            ? `<p class="small">Le client peut l’utiliser maintenant.</p>`
            : `<p class="muted small">Il manque ${plural(missing, 'point')}.</p>`
        }
        <form method="post" action="${action}">
          ${csrf}
          <input type="hidden" name="kind" value="recompense">
          <button class="btn ${canRedeem ? 'success' : ''} block big" ${canRedeem ? '' : 'disabled'}>
            ${icon('gift')}Utiliser la récompense
          </button>
        </form>
        ${
          viewer.role === 'gerant'
            ? `<details class="more">
          <summary>Corriger le solde</summary>
          <form method="post" action="${action}" class="form">
            ${csrf}
            <input type="hidden" name="kind" value="correction">
            <div class="row">
              <label class="field grow">Correction<input type="number" name="delta" required placeholder="ex : -3" inputmode="numeric"></label>
              <label class="field grow2">Raison<input type="text" name="note" maxlength="80" required placeholder="ex : erreur de saisie"></label>
            </div>
            <button class="btn block">${icon('pencil')}Corriger</button>
          </form>
        </details>`
            : ''
        }
      </section>

      <section class="card">
        <div class="card-title">${icon('phone')}<h2>Téléphone du client</h2></div>
        <p class="muted small">Apple Wallet : ${
          options.appleDevices
            ? `carte installée sur ${plural(options.appleDevices, 'appareil')}`
            : 'pas encore installée'
        }. Les cartes Google Wallet et la page web se mettent aussi à jour à chaque changement.</p>
        <details class="more">
          <summary>Renvoyer la carte au client (nouveau téléphone…)</summary>
          <p class="muted small">Le client scanne ce QR code pour retrouver sa carte :</p>
          <div class="qr small">${options.cardQrSvg}</div>
        </details>
      </section>

      <section class="card">
        <div class="card-title">${icon('clock')}<h2>Historique</h2></div>
        ${
          options.history.length
            ? `<ul class="timeline">${options.history
                .map(
                  (t) => `<li class="${t.delta > 0 ? 'plus' : 'minus'}">
                    <span class="tl-ico">${icon(KIND_ICONS[t.kind] ?? 'plus', 'ico sm')}</span>
                    <span class="tl-main">${esc(KIND_LABELS[t.kind] ?? t.kind)}${t.note ? ` · ${esc(t.note)}` : ''}
                    <small>${esc(dateFr(t.created_at))}${t.staff_name ? ` · ${esc(t.staff_name)}` : ''}</small></span>
                    <b class="num">${t.delta > 0 ? '+' : ''}${t.delta}</b></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted small">Aucun mouvement pour l’instant.</p>'
        }
      </section>
      ${
        viewer.role === 'gerant'
          ? `<details class="danger-zone">
        <summary>${icon('trash', 'ico sm')}Supprimer ce client</summary>
        <p class="muted small">À faire si le client vous le demande (RGPD). La carte, son solde et tout son historique
        sont effacés définitivement ; la carte ne fonctionne plus sur son téléphone.</p>
        <form method="post" action="/espace/client/${esc(customer.id)}/supprimer" class="form">
          ${csrf}
          <label class="check"><input type="checkbox" name="confirm" value="1" required> Je confirme la suppression définitive</label>
          <button class="btn ghost-danger block">${icon('trash')}Supprimer définitivement</button>
        </form>
      </details>`
          : ''
      }`,
  });
}

export function scannerPage(viewer: Viewer): string {
  return layout({
    title: 'Scanner',
    viewer,
    active: 'scanner',
    scripts: ['<script src="/vendor/html5-qrcode.min.js" defer></script>', script('scanner.js')],
    body: `<header class="page-head">
        <h1>Scanner une carte</h1>
        <p class="muted">Pointez la caméra vers le QR code de la carte du client.</p>
      </header>
      <div class="scanner">
        <div id="reader" class="reader"></div>
        <span class="scanner-frame" aria-hidden="true"></span>
      </div>
      <form class="searchbar code-search" action="/espace" method="get">
        ${icon('search')}
        <input name="q" placeholder="Ou tapez le code (ex : K7P2QX)" autocapitalize="characters" autocomplete="off"
          aria-label="Code client" enterkeyhint="go" maxlength="80">
        <button class="btn primary">OK</button>
      </form>`,
  });
}

/** Couleurs proposées en un tap dans les réglages (le sélecteur libre reste disponible). */
const SWATCHES = ['#111827', '#4f46e5', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#0284c7'];

export function settingsPage(viewer: Viewer, flash: Flash | null): string {
  const merchant = viewer.merchant;
  const preview = { first_name: 'Camille', points: Math.max(1, Math.floor(merchant.reward_points * 0.6)) };
  const textColor = (value: string, label: string) =>
    `<label class="seg-item"><input type="radio" name="text_color" value="${value}" ${
      merchant.text_color === value ? 'checked' : ''
    }><span>${label}</span></label>`;
  return layout({
    title: 'Réglages',
    viewer,
    active: 'reglages',
    scripts: [script('settings.js')],
    body: `<header class="page-head"><h1>Réglages de la carte</h1></header>
      ${flashBox(flash)}
      <div class="preview">${walletCard(merchant, preview)}</div>
      <form method="post" class="form" id="settings">
        ${csrfField(viewer)}
        <section class="card">
          <div class="card-title">${icon('star')}<h2>Votre commerce</h2></div>
          <label class="field">Nom du commerce<input name="name" required maxlength="60" value="${esc(merchant.name)}"></label>
          <div class="field">
            <span id="logo-label">Logo (PNG, 1 Mo max)</span>
            <label class="dropzone">
              ${icon('image')}<span data-logo-name>${merchant.has_logo ? 'Changer le logo' : 'Choisir une image'}</span>
              <input type="file" accept="image/png" id="logo-file" aria-labelledby="logo-label">
            </label>
            <p class="field-error" data-logo-error hidden>Le logo doit être une image PNG de moins de 1 Mo.</p>
          </div>
          <input type="hidden" name="logo_data" id="logo-data">
          ${
            merchant.has_logo
              ? '<label class="check"><input type="checkbox" name="remove_logo" value="1"><span>Supprimer le logo actuel</span></label>'
              : ''
          }
        </section>
        <section class="card">
          <div class="card-title">${icon('sparkles')}<h2>Apparence</h2></div>
          <div class="field">
            <span>Couleur de la carte</span>
            <div class="swatches">
              ${SWATCHES.map(
                (c) => `<button type="button" class="swatch" style="--s:${c}" data-swatch="${c}" aria-label="Couleur ${c}"></button>`,
              ).join('')}
              <label class="swatch custom" title="Autre couleur">${icon('plus', 'ico sm')}
                <input type="color" name="color" value="${esc(merchant.color)}" aria-label="Autre couleur">
              </label>
            </div>
          </div>
          <div class="field">
            <span>Couleur du texte</span>
            <div class="segmented">${textColor('#ffffff', 'Blanc')}${textColor('#111827', 'Noir')}</div>
          </div>
        </section>
        <section class="card">
          <div class="card-title">${icon('gift')}<h2>Récompense</h2></div>
          <div class="row">
            <label class="field grow">Points requis<input type="number" name="reward_points" min="1" max="1000" required value="${merchant.reward_points}" inputmode="numeric"></label>
            <label class="field grow2">Récompense<input name="reward_label" required maxlength="60" value="${esc(merchant.reward_label)}" placeholder="Un café offert"></label>
          </div>
          <p class="muted small">Jusqu’à 12 points, la carte affiche des tampons ; au-delà, une barre de progression.</p>
        </section>
        <section class="card">
          <div class="card-title">${icon('shield')}<h2>Anti-fraude</h2></div>
          <label class="field">Plafond de points par vendeur et par jour
            <input type="number" name="daily_cap" min="1" max="100000" inputmode="numeric" placeholder="Pas de limite"
              value="${merchant.daily_cap ?? ''}">
          </label>
          <p class="muted small">Laissez vide pour ne fixer aucune limite. Au-delà du plafond, le vendeur ne peut plus ajouter
          de points jusqu’au lendemain, et vous voyez une alerte sur votre écran Clients. Vous-même n’avez jamais de plafond.</p>
        </section>
        <p class="muted small center">Les cartes déjà installées chez vos clients seront mises à jour automatiquement.</p>
        <div class="sticky-action">
          <button class="btn primary block big">${icon('check')}Enregistrer</button>
        </div>
      </form>
      <section class="card">
        <div class="card-title">${icon('card')}<h2>Abonnement</h2></div>
        <p class="muted small">${esc(billingSummary(viewer))}</p>
        <a class="btn block" href="/espace/abonnement">${icon('card')}Voir mon abonnement</a>
      </section>
      <section class="card">
        <div class="card-title">${icon('receipt')}<h2>Caisse</h2></div>
        <p class="muted small">Reliez votre caisse SumUp, Zettle ou Square : les points se calculent sur le montant payé.</p>
        <a class="btn block" href="/espace/caisse">${icon('receipt')}Relier ma caisse</a>
      </section>
      <section class="card">
        <div class="card-title">${icon('printer')}<h2>Affiche QR</h2></div>
        <p class="muted small">À poser près de la caisse : vos clients la scannent pour créer leur carte.</p>
        <a class="btn block" href="/espace/affiche">${icon('printer')}Voir et imprimer l’affiche</a>
      </section>
      <section class="card">
        <div class="card-title">${icon('lock')}<h2>Vos données</h2></div>
        <p class="muted small">Le téléphone et l’e-mail de vos clients sont chiffrés avec une clé propre à votre commerce.
        Une carte sans passage depuis 3 ans est supprimée automatiquement (RGPD).</p>
        <a class="btn block" href="/espace/export/clients.csv" download>${icon('download')}Exporter mes clients (Excel)</a>
      </section>`,
  });
}

export function teamPage(viewer: Viewer, staff: Staff[], flash: Flash | null, today: StaffToday[] = []): string {
  const csrf = csrfField(viewer);
  const cap = viewer.merchant.daily_cap;
  const rows = staff
    .map((s) => {
      const disabled = s.disabled_at !== null;
      const toggle =
        s.role === 'vendeur'
          ? `<form method="post" action="/espace/equipe/${esc(s.id)}/${disabled ? 'activer' : 'desactiver'}">
              ${csrf}<button class="btn small${disabled ? '' : ' ghost-danger'}">${disabled ? 'Réactiver' : 'Désactiver'}</button></form>`
          : '';
      const given = today.find((t) => t.staff_id === s.id)?.points ?? 0;
      const limit = s.role === 'vendeur' && cap !== null ? ` / ${cap}` : '';
      return `<li class="list-row${disabled ? ' off' : ''}">${avatar(s.name)}
          <span class="list-main"><b>${esc(s.name)} <span class="badge${s.role === 'gerant' ? ' brand' : ''}">${s.role === 'gerant' ? 'Gérant' : 'Vendeur'}</span></b>
            <small>${esc(s.email)}${disabled ? ' · désactivé' : ''}</small>
            <small class="today${limit && given >= cap! ? ' over' : ''}">Aujourd’hui : ${given}${limit} pts donnés</small></span>${toggle}</li>`;
    })
    .join('');
  return layout({
    title: 'Équipe',
    viewer,
    active: 'equipe',
    body: `<header class="page-head"><h1>Équipe</h1>
        <p class="muted small">Un vendeur peut chercher les clients, ajouter des points et valider une récompense.
        Il ne peut ni corriger un solde, ni changer les réglages, ni gérer l’équipe.</p></header>
      ${flashBox(flash)}
      <ul class="list team">${rows}</ul>
      <section class="card">
        <div class="card-title">${icon('userPlus')}<h2>Ajouter un vendeur</h2></div>
        <form method="post" action="/espace/equipe" class="form">
          ${csrf}
          <label class="field">Prénom<input name="name" required maxlength="40" autocomplete="off"></label>
          <label class="field">E-mail<input name="email" type="email" required maxlength="120" autocomplete="off" inputmode="email"></label>
          <label class="field">Mot de passe provisoire<input name="password" type="password" required minlength="10" autocomplete="new-password" data-reveal></label>
          <p class="muted small">10 caractères minimum. Donnez-le au vendeur de vive voix.</p>
          <button class="btn primary block">${icon('userPlus')}Créer le compte</button>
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
    body: `<header class="page-head no-print"><h1>Affiche QR</h1>
        <p class="muted small">Imprimez-la et posez-la près de la caisse. Vos clients la scannent pour créer leur carte.</p></header>
      <div class="poster" style="--c:${esc(merchant.color)};--t:${esc(merchant.text_color)}">
        ${merchant.has_logo ? `<img class="poster-logo" src="/logo/${esc(merchant.slug)}.png" alt="">` : ''}
        <h1>${esc(merchant.name)}</h1>
        <p class="lead">Votre carte de fidélité, directement dans votre téléphone</p>
        <div class="qr">${qrSvg}</div>
        <ol class="steps"><li><b>1</b>Scannez</li><li><b>2</b>Inscrivez-vous</li><li><b>3</b>Cumulez</li></ol>
        <p class="reward">${icon('gift')}${merchant.reward_points} points = ${esc(merchant.reward_label)}</p>
        <p class="small">iPhone (Apple Wallet) et Android (Google Wallet)<br><span class="url">${esc(enrollUrl)}</span></p>
      </div>
      <p class="center no-print"><button class="btn primary big" data-print>${icon('printer')}Imprimer l’affiche</button></p>`,
  });
}


/** Mon compte : double vérification et adresse e-mail. */
export function securityPage(
  viewer: Viewer,
  options: { flash: Flash | null; required: boolean; setup?: { qrSvg: string; secret: string } },
): string {
  const csrf = csrfField(viewer);
  const status = viewer.totpEnabled
    ? `<p class="status ok">${icon('check')}<span><b>Activée.</b> À chaque connexion, un code à 6 chiffres vous est demandé.</span></p>
       ${
         options.required
           ? '<p class="muted small">La double vérification est obligatoire pour les gérants : elle ne peut pas être désactivée.</p>'
           : `<form method="post" action="/espace/securite/desactiver">${csrf}<button class="btn ghost-danger block">Désactiver</button></form>`
       }`
    : options.setup
      ? `<ol class="install-steps">
          <li><span class="step-num">1</span><span>Ouvrez une application d’authentification : <b>Mots de passe</b> (iPhone),
            <b>Google Authenticator</b> ou <b>Microsoft Authenticator</b> (gratuites).</span></li>
          <li><span class="step-num">2</span><span>Scannez ce QR code (ou tapez la clé à la main).</span></li>
          <li><span class="step-num">3</span><span>Tapez le code à 6 chiffres affiché pour vérifier.</span></li>
        </ol>
        <div class="center"><div class="qr">${options.setup.qrSvg}</div>
          <p class="muted small">Clé : <span class="code secret">${esc(formatSecret(options.setup.secret))}</span></p></div>
        <form method="post" action="/espace/securite/activer" class="form">
          ${csrf}
          <label class="field">Code à 6 chiffres<input class="otp" name="code" required inputmode="numeric" pattern="[0-9 ]{6,7}"
            maxlength="7" autocomplete="one-time-code" placeholder="123456"></label>
          <button class="btn primary block big">${icon('shield')}Activer la double vérification</button>
        </form>`
      : '';
  return layout({
    title: 'Mon compte',
    viewer,
    body: `<a class="back" href="/espace">${icon('back')}Retour</a>
      <header class="page-head"><h1>Mon compte</h1>
        <p class="muted small">${esc(viewer.name)} · ${esc(viewer.email)}</p></header>
      ${flashBox(options.flash)}
      ${
        options.required && !viewer.totpEnabled
          ? `<div class="alert err">${icon('shield')}<span>Pour protéger les données de vos clients, la double vérification est
             obligatoire pour les gérants. Activez-la pour accéder à votre espace (2 minutes).</span></div>`
          : ''
      }
      <section class="card">
        <div class="card-title">${icon('shield')}<h2>Double vérification</h2></div>
        <p class="muted small">En plus du mot de passe, un code à 6 chiffres affiché par une application de votre téléphone.
        Même si quelqu’un vole votre mot de passe, il ne peut pas entrer.</p>
        ${status}
      </section>
      <section class="card">
        <div class="card-title">${icon('mail')}<h2>Adresse e-mail</h2></div>
        ${
          viewer.emailVerified
            ? `<p class="status ok">${icon('check')}<span>Adresse confirmée.</span></p>`
            : `<p class="muted small">Pas encore confirmée. Elle sert à recevoir un lien si vous oubliez votre mot de passe.</p>
               <form method="post" action="/espace/securite/email">${csrf}<button class="btn block">${icon('mail')}Renvoyer l’e-mail</button></form>`
        }
      </section>`,
  });
}

// ---------- Offres ----------

const TARGET_LABEL = (c: Campaign) =>
  c.target === 'tous' ? 'Tous les clients qui acceptent les offres' : `Clients absents depuis ${c.inactive_days} jours`;

export function offersPage(options: {
  viewer: Viewer;
  flash: Flash | null;
  audience: { optin: number; total: number; inactive: Record<number, number> };
  campaigns: Campaign[];
  nextAt: Date | null;
  values?: { title?: string; body?: string; target?: string; inactive_days?: number | null; days?: number };
}): string {
  const { viewer, audience } = options;
  const csrf = csrfField(viewer);
  const v = options.values ?? {};
  const target = v.target ?? 'tous';
  const now = Date.now();
  const history = options.campaigns.length
    ? `<ul class="list offers">${options.campaigns
        .map((c) => {
          const live = new Date(c.ends_at).getTime() > now;
          return `<li class="list-row offer-row">
            <span class="list-main"><b>${esc(c.title)}</b>
              <small>${esc(dateFr(c.created_at))} · ${esc(TARGET_LABEL(c))}</small>
              <small>${plural(c.recipients, 'carte')}${c.emails ? ` · ${plural(c.emails, 'e-mail')}` : ''} ·
                ${live ? `jusqu’au ${esc(dateFr(c.ends_at))}` : 'terminée'}</small></span>
            ${
              live
                ? `<form method="post" action="/espace/offres/${esc(c.id)}/arreter">${csrf}<button class="btn small">Arrêter</button></form>`
                : '<span class="badge">Terminée</span>'
            }</li>`;
        })
        .join('')}</ul>`
    : '<p class="muted small">Aucune offre envoyée pour l’instant.</p>';

  const radio = (value: string, label: string, hint: string) =>
    `<label class="choice"><input type="radio" name="target" value="${value}"${target === value ? ' checked' : ''}>
      <span><b>${label}</b><small>${hint}</small></span></label>`;
  const select = (name: string, values: number[], current: number | null | undefined, unit: string) =>
    `<select name="${name}">${values
      .map((n) => `<option value="${n}"${current === n ? ' selected' : ''}>${n} ${unit}</option>`)
      .join('')}</select>`;

  const form =
    options.nextAt && options.nextAt.getTime() > now
      ? `<p class="status">${icon('clock')}<span>Une offre par jour au maximum, pour ne pas lasser vos clients.
          Prochain envoi possible le ${esc(dateFr(options.nextAt))}.</span></p>`
      : audience.optin === 0
        ? `<p class="status">${icon('alert')}<span>Aucun client n’a encore accepté de recevoir vos offres
            (case cochée à l’inscription). Vous pourrez en envoyer dès qu’il y en aura.</span></p>`
        : `<form method="post" action="/espace/offres" class="form">
          ${csrf}
          <label class="field">Titre (visible sur la carte)
            <input name="title" required maxlength="40" value="${esc(v.title)}" placeholder="Double points ce week-end"></label>
          <label class="field">Message
            <textarea name="body" required maxlength="200" rows="3" placeholder="Vos points comptent double samedi et dimanche !">${esc(v.body)}</textarea></label>
          <fieldset class="field"><legend>À qui ?</legend>
            ${radio('tous', `Tous (${plural(audience.optin, 'client')})`, 'Ceux qui ont accepté de recevoir vos offres')}
            ${radio('inactifs', 'Les clients qui ne viennent plus', 'Pour les faire revenir : une petite attention')}
            <label class="field inline">Absents depuis ${select('inactive_days', [30, 60, 90], v.inactive_days ?? 60, 'jours')}</label>
            <p class="muted tiny">Absents depuis 30 jours : ${audience.inactive[30]} · 60 jours : ${audience.inactive[60]} · 90 jours : ${audience.inactive[90]}</p>
          </fieldset>
          <label class="field">Durée de l’offre ${select('days', [7, 14, 30], v.days ?? 7, 'jours')}</label>
          <button class="btn primary block big">${icon('megaphone')}Envoyer l’offre</button>
        </form>`;

  return layout({
    title: 'Offres',
    viewer,
    active: 'offres',
    body: `<header class="page-head"><h1>Offres</h1>
        <p class="muted small">L’offre s’affiche sur la carte de vos clients. Ceux qui ont la carte dans Apple Wallet ou
        Google Wallet reçoivent une notification, et ceux qui ont donné leur e-mail reçoivent un e-mail.</p></header>
      ${flashBox(options.flash)}
      <section class="card">
        <div class="card-title">${icon('megaphone')}<h2>Nouvelle offre</h2></div>
        <p class="muted small">${plural(audience.optin, 'client')} sur ${audience.total} ${audience.optin > 1 ? 'acceptent' : 'accepte'} vos offres.
        Les autres ne reçoivent rien (c’est la loi : il faut leur accord).</p>
        ${form}
      </section>
      <section class="card">
        <div class="card-title">${icon('clock')}<h2>Offres envoyées</h2></div>
        ${history}
      </section>`,
  });
}

// ---------- Statistiques ----------

/** Graphique en barres (une seule série : les passages par jour), dessiné en SVG côté serveur. */
function dailyChart(daily: Insights['daily']): string {
  const W = 340;
  const H = 150;
  const top = 18;
  const bottom = 22;
  const max = Math.max(1, ...daily.map((d) => d.visits));
  const step = W / daily.length;
  const barW = Math.max(3, step - 2); // 2 px d'écart entre les barres
  const plotH = H - top - bottom;
  const peak = daily.reduce((best, d, i) => (d.visits > (daily[best]?.visits ?? -1) ? i : best), 0);
  const fmt = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const bars = daily
    .map((d, i) => {
      const h = d.visits ? Math.max(3, (d.visits / max) * plotH) : 0;
      const x = i * step + (step - barW) / 2;
      const y = top + plotH - h;
      const label = `${fmt(d.day)} : ${plural(d.visits, 'passage')}, ${plural(d.points, 'point')}`;
      // Zone de survol plus large que la barre, avec une bulle d'information (title).
      return `<g class="bar"><title>${esc(label)}</title>
        <rect class="hit" x="${(i * step).toFixed(1)}" y="${top}" width="${step.toFixed(1)}" height="${plotH}"/>
        ${h ? `<path class="mark" d="M${x.toFixed(1)},${(top + plotH).toFixed(1)}v${(-(h - Math.min(4, h / 2))).toFixed(1)}q0,-${Math.min(4, h / 2).toFixed(1)} ${Math.min(4, h / 2).toFixed(1)},-${Math.min(4, h / 2).toFixed(1)}h${(barW - 2 * Math.min(4, h / 2)).toFixed(1)}q${Math.min(4, h / 2).toFixed(1)},0 ${Math.min(4, h / 2).toFixed(1)},${Math.min(4, h / 2).toFixed(1)}v${(h - Math.min(4, h / 2)).toFixed(1)}z"/>` : ''}
        ${i === peak && d.visits ? `<text class="peak" x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${d.visits}</text>` : ''}
      </g>`;
    })
    .join('');
  const first = daily[0];
  const last = daily[daily.length - 1];
  const total = daily.reduce((s, d) => s + d.visits, 0);
  return `<figure class="chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Passages par jour sur 30 jours : ${total} au total, maximum ${max} en un jour">
      <line class="axis" x1="0" x2="${W}" y1="${top + plotH + 0.5}" y2="${top + plotH + 0.5}"/>
      ${bars}
      <text class="tick" x="0" y="${H - 6}">${first ? esc(fmt(first.day)) : ''}</text>
      <text class="tick" x="${W}" y="${H - 6}" text-anchor="end">${last ? 'Aujourd’hui' : ''}</text>
    </svg>
    <details class="table-view"><summary>Voir le tableau</summary>
      <table><thead><tr><th>Jour</th><th>Passages</th><th>Points</th></tr></thead><tbody>${[...daily]
        .reverse()
        .map((d) => `<tr><td>${esc(fmt(d.day))}</td><td class="num">${d.visits}</td><td class="num">${d.points}</td></tr>`)
        .join('')}</tbody></table>
    </details>
  </figure>`;
}

export function statsPage(viewer: Viewer, data: Insights): string {
  const pct = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)} %` : '—');
  const tile = (value: string | number, label: string, hint?: string) =>
    `<div class="stat"><b class="num">${value}</b><small>${label}</small>${hint ? `<small class="hint">${hint}</small>` : ''}</div>`;
  const inactive60 = data.inactive.find((i) => i.days === 60)?.count ?? 0;
  return layout({
    title: 'Statistiques',
    viewer,
    body: `<a class="back" href="/espace">${icon('back')}Clients</a>
      <header class="page-head"><h1>Statistiques</h1><p class="muted small">Les 30 derniers jours.</p></header>
      <section class="stats stats-grid">
        ${tile(data.visits, 'passages')}
        ${tile(data.activeCustomers, 'clients venus')}
        ${tile(data.newCustomers, 'nouveaux clients')}
        ${tile(data.points, 'points donnés')}
        ${tile(data.rewards, 'récompenses')}
        ${tile(pct(data.returning, data.customers), 'reviennent', `${data.returning} sur ${data.customers}`)}
      </section>
      <section class="card">
        <div class="card-title">${icon('chart')}<h2>Passages par jour</h2></div>
        ${dailyChart(data.daily)}
      </section>
      <section class="card">
        <div class="card-title">${icon('clock')}<h2>Clients qui ne viennent plus</h2></div>
        <ul class="kv-list">${data.inactive
          .map((i) => `<li><span>Absents depuis ${i.days} jours</span><b class="num">${i.count}</b></li>`)
          .join('')}</ul>
        ${
          inactive60
            ? `<a class="btn primary block" href="/espace/offres?cible=inactifs">${icon('megaphone')}Relancer les clients absents</a>
               <p class="muted tiny">Seuls ceux qui ont accepté vos offres (${data.optin} au total) les recevront.</p>`
            : '<p class="muted small">Personne n’est absent depuis 60 jours : bravo !</p>'
        }
      </section>
      <section class="card">
        <div class="card-title">${icon('team')}<h2>Équipe</h2></div>
        <ul class="kv-list">${data.team
          .map((t) => `<li><span>${esc(t.name)}</span><span class="muted small">${plural(t.visits, 'passage')} ·</span><b class="num">${t.points} pts</b></li>`)
          .join('')}</ul>
      </section>
      <section class="card">
        <div class="card-title">${icon('star')}<h2>Meilleurs clients</h2></div>
        ${
          data.top.length
            ? `<ul class="list">${data.top
                .map(
                  (c) => `<li><a class="list-row" href="/espace/client/${esc(c.id)}">${avatar(c.first_name)}
                  <span class="list-main"><b>${esc(c.first_name)}</b><small>${esc(c.code)}</small></span>
                  <span class="muted small">${plural(c.visits, 'passage')}</span>${icon('chevron', 'ico chevron')}</a></li>`,
                )
                .join('')}</ul>`
            : '<p class="muted small">Pas encore de passage ce mois-ci.</p>'
        }
      </section>`,
  });
}

// ---------- Abonnement ----------

const PRICE = (n: number) => `${n} €/mois`;
const dayFr = (d: Date | string) => new Date(d).toLocaleDateString('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' });

/** Une phrase qui résume l'abonnement (Réglages). */
export function billingSummary(viewer: Viewer): string {
  const m = viewer.merchant;
  const a = viewer.access;
  if (m.billing_status === 'actif' || m.billing_status === 'impaye') {
    const plan = m.plan ? PLANS[m.plan].label : 'Abonnement';
    return a.unpaid ? `${plan} : dernier paiement en échec.` : `Formule ${plan}${m.paid_until ? `, renouvelée le ${dayFr(m.paid_until)}` : ''}.`;
  }
  if (a.trialDaysLeft !== null) return `Essai gratuit : ${plural(a.trialDaysLeft, 'jour')} restant${a.trialDaysLeft > 1 ? 's' : ''}.`;
  if (m.status === 'actif') return 'Abonnement actif.';
  return 'Choisissez votre formule.';
}

export function billingPage(viewer: Viewer, flash: Flash | null): string {
  const m = viewer.merchant;
  const a = viewer.access;
  const csrf = csrfField(viewer);
  const subscribed = m.billing_status === 'actif' || m.billing_status === 'impaye';
  let status: string;
  if (!config.stripe.enabled) {
    status = `<p>${m.status === 'actif' ? 'Votre abonnement est actif.' : 'Vous êtes en période d’essai.'}</p>
      <p class="muted small">Le paiement se fait pour l’instant par facture et virement : contactez-nous pour toute question.</p>`;
  } else if (subscribed) {
    status = `<p><b>Formule ${esc(m.plan ? PLANS[m.plan].label : '')}</b>${m.paid_until ? ` · prochain prélèvement le ${esc(dayFr(m.paid_until))}` : ''}</p>
      ${a.unpaid ? `<p class="alert err">${icon('alert')}<span>Le dernier paiement a échoué. Mettez à jour votre carte ou votre IBAN pour éviter l’arrêt de l’abonnement.</span></p>` : ''}
      <form method="post" action="/espace/abonnement/portail">${csrf}
        <button class="btn primary block">${icon('card')}Gérer mon abonnement</button></form>
      <p class="muted small">Carte ou IBAN, factures, changement de formule, résiliation : tout se fait sur la page sécurisée de Stripe.</p>`;
  } else if (!a.ok) {
    status = `<p class="alert err">${icon('alert')}<span>${
      a.reason === 'essai_termine' ? 'Votre essai gratuit est terminé.' : 'Votre abonnement est arrêté.'
    } Choisissez une formule pour continuer : vos clients et leurs points sont conservés, et leurs cartes fonctionnent toujours.</span></p>`;
  } else if (a.trialDaysLeft !== null) {
    status = `<p>Essai gratuit : <b>${plural(a.trialDaysLeft, 'jour')}</b> restant${a.trialDaysLeft > 1 ? 's' : ''} (jusqu’au ${esc(dayFr(a.trialEndsAt!))}).</p>
      <p class="muted small">Toutes les fonctions sont ouvertes pendant l’essai. Choisissez une formule quand vous voulez.</p>`;
  } else {
    status = '<p>Votre abonnement est actif.</p>';
  }
  const plans = config.stripe.enabled && !subscribed
    ? (Object.entries(PLANS) as [Plan, (typeof PLANS)[Plan]][])
        .map(
          ([id, plan]) => `<form method="post" action="/espace/abonnement/choisir" class="card plan${id === 'pro' ? ' featured' : ''}">
          ${csrf}<input type="hidden" name="plan" value="${id}">
          <div class="plan-head"><h2>${esc(plan.label)}</h2><p class="plan-price">${PRICE(plan.price)}<small> HT</small></p></div>
          <ul class="plan-features">${plan.features.map((f) => `<li>${icon('check', 'ico sm')}${esc(f)}</li>`).join('')}</ul>
          <button class="btn ${id === 'pro' ? 'primary' : ''} block">${icon('card')}Choisir ${esc(plan.label)}</button>
        </form>`,
        )
        .join('')
    : '';
  return layout({
    title: 'Abonnement',
    viewer,
    active: 'reglages',
    body: `<a class="back" href="/espace/reglages">${icon('back')}Réglages</a>
      <header class="page-head"><h1>Abonnement</h1></header>
      ${flashBox(flash)}
      <section class="card">${status}</section>
      ${plans}
      ${
        plans
          ? `<p class="muted small center">Paiement par carte bancaire ou prélèvement SEPA, sur la page sécurisée de Stripe.
        Sans engagement : résiliable à tout moment. Facture envoyée chaque mois par e-mail.</p>`
          : ''
      }`,
  });
}

// ---------- Caisse ----------

export function posPage(viewer: Viewer, connections: PosConnection[], flash: Flash | null): string {
  const m = viewer.merchant;
  const csrf = csrfField(viewer);
  const rows = (Object.entries(POS_PROVIDERS) as [PosProvider, { label: string }][])
    .map(([id, p]) => {
      const c = connections.find((x) => x.provider === id);
      if (c) {
        return `<li class="list-row">${icon('receipt')}<span class="list-main"><b>${esc(p.label)} <span class="badge${c.status === 'actif' ? ' brand' : ''}">${
          c.status === 'actif' ? 'Reliée' : 'À reconnecter'
        }</span></b><small>${c.last_payment_at ? `Dernier paiement reçu : ${esc(dateFr(c.last_payment_at))}` : 'Aucun paiement reçu pour l’instant'}</small></span>
          <form method="post" action="/espace/caisse/${id}/delier">${csrf}<button class="btn small ghost-danger">Délier</button></form></li>`;
      }
      return `<li class="list-row">${icon('receipt')}<span class="list-main"><b>${esc(p.label)}</b><small>${
        providerEnabled(id) ? 'Non reliée' : 'Bientôt disponible'
      }</small></span>${
        providerEnabled(id)
          ? `<form method="post" action="/espace/caisse/relier/${id}">${csrf}<button class="btn small primary">Relier</button></form>`
          : ''
      }</li>`;
    })
    .join('');
  const mode = (value: 'montant' | 'passage', label: string) =>
    `<label class="seg-item"><input type="radio" name="pos_mode" value="${value}" ${m.pos_mode === value ? 'checked' : ''}><span>${label}</span></label>`;
  return layout({
    title: 'Caisse',
    viewer,
    active: 'reglages',
    body: `<a class="back" href="/espace/reglages">${icon('back')}Réglages</a>
      <header class="page-head"><h1>Caisse</h1>
        <p class="muted small">Le client présente sa carte, vous touchez « Points du ticket de caisse » sur sa fiche,
        puis vous l’encaissez comme d’habitude. Les points arrivent tout seuls, calculés sur le montant réellement payé.</p></header>
      ${flashBox(flash)}
      <ul class="list">${rows}</ul>
      <form method="post" action="/espace/caisse/regle" class="card form">
        ${csrf}
        <div class="card-title">${icon('settings')}<h2>Calcul des points</h2></div>
        <div class="segmented">${mode('montant', 'Selon le montant')}${mode('passage', 'Par passage')}</div>
        <div class="row">
          <label class="field grow">1 point tous les … €<input type="number" name="pos_euros_per_point" min="1" max="1000" required value="${m.pos_euros_per_point}" inputmode="numeric"></label>
          <label class="field grow">Points par passage<input type="number" name="pos_points_per_visit" min="1" max="100" required value="${m.pos_points_per_visit}" inputmode="numeric"></label>
        </div>
        <p class="muted small">« Selon le montant » : un ticket de 23 € donne 4 points si vous choisissez 1 point tous les 5 €.
        « Par passage » : le même nombre de points pour chaque passage payé, quel que soit le montant.</p>
        <button class="btn primary block">${icon('check')}Enregistrer</button>
      </form>
      <section class="card">
        <div class="card-title">${icon('shield')}<h2>Bon à savoir</h2></div>
        <ul class="small muted bullets">
          <li>AKFID ne reçoit que le montant du paiement : jamais le numéro de carte bancaire.</li>
          <li>Un paiement arrivé jusqu’à 3 minutes avant le scan est aussi associé ; ensuite, le client attend son ticket 10 minutes.</li>
          <li>Si deux clients sont encaissés en même temps, vérifiez le montant affiché dans l’historique ; vous pouvez corriger un solde.</li>
          <li>Les remboursements ne retirent pas les points automatiquement.</li>
        </ul>
      </section>`,
  });
}
