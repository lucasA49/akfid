// Scanner de QR code (caméra du téléphone du commerçant).
const reader = document.getElementById('reader');
const fail = (text) => {
  reader.closest('.scanner').classList.add('failed');
  reader.innerHTML = '<p class="alert err">' + text + '</p>';
};
if (!window.Html5Qrcode) {
  fail('Le scanner n’a pas pu se charger. Tapez le code ci-dessous.');
} else {
  const scanner = new Html5Qrcode('reader');
  let done = false;
  scanner
    .start({ facingMode: 'environment' }, {
      fps: 10,
      // Zone de lecture alignée sur le cadre blanc dessiné par-dessus la vidéo (64 % du côté).
      qrbox: (w, h) => {
        const side = Math.floor(Math.min(w, h) * 0.64);
        return { width: side, height: side };
      },
      aspectRatio: 1,
    }, (text) => {
      if (done) return;
      done = true;
      scanner.stop().finally(() => {
        location.href = '/espace?q=' + encodeURIComponent(text.trim());
      });
    })
    .catch(() => {
      fail('Caméra indisponible (autorisez-la, et utilisez une adresse en https). Tapez le code ci-dessous.');
    });
}
