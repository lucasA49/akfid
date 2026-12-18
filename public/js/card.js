// Carte du client : se met à jour en direct quand le commerçant ajoute des points.
const card = document.querySelector('[data-card]');
const toast = document.getElementById('toast');
const $ = (selector) => card.querySelector(selector);
let toastTimer;

function showToast(text) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3500);
}

function rewardText(points, rewardPoints, rewardLabel) {
  const remaining = rewardPoints - points;
  return remaining <= 0
    ? rewardLabel + ' : disponible !'
    : 'Encore ' + remaining + ' pt' + (remaining > 1 ? 's' : '') + ' · ' + rewardLabel;
}

// Tampons (jusqu'à 12 points) : on reconstruit la rangée et on fait « sauter » les nouveaux.
function renderStamps(stamps, before, points, rewardPoints) {
  if (stamps.children.length !== rewardPoints) {
    stamps.innerHTML = '';
    for (let i = 0; i < rewardPoints; i++) stamps.appendChild(document.createElement('i'));
  }
  [...stamps.children].forEach((stamp, i) => {
    const on = i < points;
    stamp.classList.toggle('on', on);
    stamp.classList.remove('pop');
    if (on && i >= before) {
      void stamp.offsetWidth;
      stamp.classList.add('pop');
    }
  });
}

const events = new EventSource(location.pathname.replace(/\/$/, '') + '/live');
events.onmessage = (event) => {
  const s = JSON.parse(event.data);
  const before = Number($('[data-points]').textContent);
  $('[data-points]').textContent = s.points;
  $('[data-progress-text]').textContent = s.points + ' / ' + s.rewardPoints;
  const bar = $('[data-bar]');
  if (bar) bar.style.width = Math.min(100, Math.round((s.points / s.rewardPoints) * 100)) + '%';
  const stamps = $('[data-stamps]');
  if (stamps && s.rewardPoints <= 12) renderStamps(stamps, before, s.points, s.rewardPoints);
  $('[data-reward]').textContent = rewardText(s.points, s.rewardPoints, s.rewardLabel);
  card.classList.toggle('ready', s.points >= s.rewardPoints);
  // Offre envoyée (ou arrêtée) par le commerçant pendant que la carte est ouverte.
  const offer = document.querySelector('[data-offer]');
  if (offer && s.offer !== undefined) {
    offer.hidden = !s.offer;
    if (s.offer) {
      offer.querySelector('[data-offer-title]').textContent = s.offer.title;
      offer.querySelector('[data-offer-body]').textContent = s.offer.body;
    }
  }
  const diff = s.points - before;
  if (diff !== 0) {
    showToast(diff > 0 ? '+' + diff + ' point' + (diff > 1 ? 's' : '') + ' ajouté' + (diff > 1 ? 's' : '') : diff + ' points');
    card.classList.remove('bump');
    void card.offsetWidth;
    card.classList.add('bump');
    if (navigator.vibrate) navigator.vibrate(diff > 0 ? [10, 40, 10] : 10);
  }
};

// Ajouter la carte à l'écran d'accueil : guide pas à pas sur iPhone, bouton sur Android.
const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iosGuide = document.querySelector('[data-install-ios]');
const androidBox = document.querySelector('[data-install-android]');
const fallback = document.querySelector('[data-install-fallback]');
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

if (installed) {
  if (fallback) fallback.hidden = true;
} else if (isIos && iosGuide) {
  iosGuide.hidden = false;
  if (fallback) fallback.hidden = true;
}

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  if (androidBox) androidBox.hidden = false;
  if (fallback) fallback.hidden = true;
});
document.querySelector('[data-install-button]')?.addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  if (androidBox) androidBox.hidden = true;
});
