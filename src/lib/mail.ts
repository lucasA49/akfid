// Envoi des e-mails (mot de passe oublié, vérification de l'adresse).
// Avec une clé Brevo : envoi réel (gratuit jusqu'à 300 e-mails par jour).
// Sans clé, en local : l'e-mail est affiché dans le terminal, pour tester sans rien configurer.
import { config } from '../config.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** Lien principal de l'e-mail (bouton). */
  link?: { label: string; url: string };
}

/** Derniers e-mails « envoyés » (utilisé par les tests automatiques). */
export const outbox: Mail[] = [];

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);

function html(mail: Mail): string {
  const paragraphs = mail.text
    .split('\n\n')
    .map((p) => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const button = mail.link
    ? `<p style="margin:24px 0"><a href="${escapeHtml(mail.link.url)}" style="background:#4f46e5;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:700;display:inline-block">${escapeHtml(mail.link.label)}</a></p>
       <p style="margin:0 0 16px;color:#5b6474;font-size:13px">Si le bouton ne marche pas, copiez ce lien : ${escapeHtml(mail.link.url)}</p>`
    : '';
  return `<!doctype html><html lang="fr"><body style="margin:0;background:#f5f6fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a">
  <div style="max-width:520px;margin:0 auto;padding:32px 20px"><div style="background:#fff;border-radius:20px;padding:28px 24px">
  <p style="margin:0 0 20px;font-weight:800;font-size:18px">${escapeHtml(config.appName)}</p>${paragraphs}${button}
  </div></div></body></html>`;
}

export async function sendMail(mail: Mail): Promise<void> {
  outbox.push(mail);
  if (outbox.length > 50) outbox.shift();
  const body = mail.link ? `${mail.text}\n\n${mail.link.label} : ${mail.link.url}` : mail.text;

  if (!config.mail.enabled) {
    if (config.https) {
      // En ligne sans Brevo : on n'écrit surtout pas le lien dans les journaux de l'hébergeur.
      console.warn(`[E-mail] non envoyé (Brevo non configuré) : « ${mail.subject} »`);
    } else {
      console.log(`\n[E-mail de test] À : ${mail.to}\nObjet : ${mail.subject}\n\n${body}\n`);
    }
    return;
  }

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.mail.brevoApiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: config.mail.fromName, email: config.mail.from },
      to: [{ email: mail.to }],
      subject: mail.subject,
      textContent: body,
      htmlContent: html(mail),
    }),
  });
  if (!response.ok) console.error(`[E-mail] Brevo a refusé l'envoi (${response.status}) : ${await response.text()}`);
}
