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

const events = new EventSource(location.pathname.replace(/\/$/, '') + '/live');
events.onmessage = (event) => {
  const s = JSON.parse(event.data);
  const before = Number($('[data-points]').textContent);
  $('[data-points]').textContent = s.points;
  $('[data-progress-text]').textContent = s.points + ' / ' + s.rewardPoints;
  $('[data-bar]').style.width = Math.min(100, Math.round((s.points / s.rewardPoints) * 100)) + '%';
  const remaining = s.rewardPoints - s.points;
  $('[data-reward]').textContent =
    remaining <= 0 ? '🎁 ' + s.rewardLabel + ' disponible !' : 'Encore ' + remaining + ' pts → ' + s.rewardLabel;
  const diff = s.points - before;
  if (diff !== 0) {
    showToast(diff > 0 ? '+' + diff + ' point' + (diff > 1 ? 's' : '') + ' 🎉' : diff + ' points');
    card.classList.remove('bump');
    void card.offsetWidth;
    card.classList.add('bump');
  }
};
