// Comportements communs à toutes les pages.

// Envoie les formulaires une seule fois (évite les doubles points si on tape deux fois).
document.addEventListener('submit', (event) => {
  const form = event.target;
  // Petite vibration sur Android quand on ajoute des points (l'iPhone l'ignore).
  if (form.hasAttribute('data-haptic') && navigator.vibrate) navigator.vibrate(12);
  setTimeout(() => form.querySelectorAll('button').forEach((b) => (b.disabled = true)), 0);
});

// Revenir en arrière ne doit pas laisser les boutons bloqués (cache du navigateur).
window.addEventListener('pageshow', (event) => {
  if (event.persisted) document.querySelectorAll('form button').forEach((b) => (b.disabled = false));
});

document.addEventListener('click', async (event) => {
  // Bouton « Imprimer ».
  if (event.target.closest('[data-print]')) window.print();

  // Bouton « Copier le lien ».
  const copy = event.target.closest('[data-copy]');
  if (copy) {
    try {
      await navigator.clipboard.writeText(copy.dataset.copy);
      copy.classList.add('done');
      copy.setAttribute('aria-label', 'Lien copié');
      setTimeout(() => {
        copy.classList.remove('done');
        copy.setAttribute('aria-label', 'Copier le lien');
      }, 1800);
    } catch {
      window.prompt('Copiez ce lien :', copy.dataset.copy);
    }
  }
});

// Bouton « œil » pour afficher le mot de passe pendant la saisie (pratique sur téléphone).
const EYE =
  '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/></svg>';
document.querySelectorAll('input[data-reveal]').forEach((input) => {
  const wrap = document.createElement('span');
  wrap.className = 'reveal-wrap';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-btn reveal-btn';
  button.setAttribute('aria-label', 'Afficher le mot de passe');
  button.setAttribute('aria-pressed', 'false');
  button.innerHTML = EYE;
  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(show));
    button.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
  });
  wrap.appendChild(button);
});

// Après un message de réussite, on nettoie l'adresse : recharger la page ne le réaffiche pas.
if (document.querySelector('[data-flash]') && location.search.includes('msg=')) {
  const url = new URL(location.href);
  url.searchParams.delete('msg');
  url.searchParams.delete('n');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

// Clavier ouvert : on range la barre d'onglets du bas (elle sauterait au-dessus du clavier).
const TYPING = 'input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=file]):not([type=hidden]), textarea, select';
const touch = window.matchMedia('(pointer: coarse)').matches; // téléphone ou tablette uniquement
document.addEventListener('focusin', (event) => {
  if (touch && event.target.matches(TYPING)) document.body.classList.add('typing');
});
document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (!document.activeElement?.matches(TYPING)) document.body.classList.remove('typing');
  }, 50);
});
