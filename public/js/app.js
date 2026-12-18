// Comportements communs à toutes les pages.

// Envoie les formulaires une seule fois (évite les doubles points si on tape deux fois).
document.addEventListener('submit', (event) => {
  const form = event.target;
  setTimeout(() => form.querySelectorAll('button').forEach((b) => (b.disabled = true)), 0);
});

// Bouton « Imprimer ».
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-print]')) window.print();
});
