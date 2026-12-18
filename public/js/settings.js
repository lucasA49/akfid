// Réglages : aperçu en direct de la carte, choix de couleur en un tap et lecture du logo.
const form = document.getElementById('settings');
const card = document.querySelector('.preview [data-card]');
const colorInput = form.elements.color;
const swatches = [...document.querySelectorAll('[data-swatch]')];
const custom = document.querySelector('.swatch.custom');

function applyColor(value) {
  card.style.setProperty('--c', value);
  const known = swatches.find((s) => s.dataset.swatch.toLowerCase() === value.toLowerCase());
  swatches.forEach((s) => s.classList.toggle('on', s === known));
  custom.classList.toggle('on', !known);
  custom.style.setProperty('--s', known ? '' : value);
}

swatches.forEach((swatch) =>
  swatch.addEventListener('click', () => {
    colorInput.value = swatch.dataset.swatch;
    applyColor(colorInput.value);
  }),
);
colorInput.addEventListener('input', () => applyColor(colorInput.value));
applyColor(colorInput.value);

// Nom, couleur du texte et récompense : l'aperçu suit la saisie.
const previewPoints = Number(card.querySelector('[data-points]').textContent);
form.addEventListener('input', (event) => {
  const field = event.target;
  if (field.name === 'name') card.querySelector('.wcard-name').textContent = field.value;
  if (field.name === 'text_color') card.style.setProperty('--t', field.value);
  if (field.name === 'reward_points' || field.name === 'reward_label') {
    const total = Number(form.elements.reward_points.value) || 1;
    const label = form.elements.reward_label.value;
    const remaining = total - previewPoints;
    card.querySelector('[data-progress-text]').textContent = previewPoints + ' / ' + total;
    card.querySelector('[data-reward]').textContent =
      remaining <= 0 ? label + ' : disponible !' : 'Encore ' + remaining + ' pt' + (remaining > 1 ? 's' : '') + ' · ' + label;
  }
});
form.addEventListener('change', (event) => {
  if (event.target.name === 'text_color') card.style.setProperty('--t', event.target.value);
});

// Logo : PNG de moins de 1 Mo, lu dans le navigateur puis envoyé avec le formulaire.
const logoInput = document.getElementById('logo-file');
const logoError = document.querySelector('[data-logo-error]');
const logoName = document.querySelector('[data-logo-name]');
logoInput.addEventListener('change', () => {
  const file = logoInput.files[0];
  logoError.hidden = true;
  if (!file) return;
  if (file.type !== 'image/png' || file.size > 1024 * 1024) {
    logoError.hidden = false;
    logoInput.value = '';
    return;
  }
  logoName.textContent = file.name;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('logo-data').value = reader.result;
    let logo = card.querySelector('.wcard-logo');
    if (logo.tagName !== 'IMG') {
      const img = document.createElement('img');
      img.className = 'wcard-logo';
      img.alt = '';
      logo.replaceWith(img);
      logo = img;
    }
    logo.src = reader.result;
  };
  reader.readAsDataURL(file);
});
