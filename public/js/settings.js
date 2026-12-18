// Réglages : aperçu en direct de la carte et lecture du logo.
const form = document.getElementById('settings');
const card = document.querySelector('.preview [data-card]');
form.color.addEventListener('input', () => card.style.setProperty('--c', form.color.value));
form.text_color.addEventListener('change', () => card.style.setProperty('--t', form.text_color.value));
form.name.addEventListener('input', () => (card.querySelector('.wcard-name').textContent = form.name.value));
document.getElementById('logo-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.type !== 'image/png' || file.size > 1024 * 1024) {
    alert('Le logo doit être une image PNG de moins de 1 Mo.');
    event.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => (document.getElementById('logo-data').value = reader.result);
  reader.readAsDataURL(file);
});
