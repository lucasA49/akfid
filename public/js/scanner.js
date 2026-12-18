// Scanner de QR code (caméra du téléphone du commerçant).
const reader = document.getElementById('reader');
if (!window.Html5Qrcode) {
  reader.innerHTML = '<p class="alert err">Le scanner n’a pas pu se charger. Tapez le code ci-dessous.</p>';
} else {
  const scanner = new Html5Qrcode('reader');
  let done = false;
  scanner
    .start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 230, height: 230 } }, (text) => {
      if (done) return;
      done = true;
      scanner.stop().finally(() => {
        location.href = '/espace?q=' + encodeURIComponent(text.trim());
      });
    })
    .catch(() => {
      reader.innerHTML =
        '<p class="alert err">Caméra indisponible (autorisez-la, et utilisez une adresse en https). Tapez le code ci-dessous.</p>';
    });
}
