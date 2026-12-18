// E-mails liés aux comptes : vérification de l'adresse et mot de passe oublié.
import { config } from '../config.js';
import { withTenant, withoutTenant } from '../db/index.js';
import { sendMail } from '../lib/mail.js';
import { audit, createAuthToken } from '../repo/staff.js';

const VERIFY_MINUTES = 7 * 24 * 60; // 7 jours
const RESET_MINUTES = 60; // 1 heure

/** Envoie (ou renvoie) le lien qui confirme l'adresse e-mail du compte. */
export async function sendVerificationEmail(account: { merchantId: string; staffId: string; email: string }): Promise<void> {
  const token = await withTenant(account.merchantId, (tx) =>
    createAuthToken(tx, { ...account, kind: 'verification', minutes: VERIFY_MINUTES }),
  );
  await sendMail({
    to: account.email,
    subject: `Confirmez votre adresse e-mail – ${config.appName}`,
    text: `Bonjour,\n\nConfirmez votre adresse e-mail pour sécuriser votre espace commerçant : elle servira si vous oubliez votre mot de passe.\n\nCe lien est valable 7 jours.`,
    link: { label: 'Confirmer mon adresse', url: `${config.baseUrl}/verification/${token}` },
  });
}

/**
 * Mot de passe oublié. La réponse affichée est toujours la même, que l'adresse existe ou non :
 * on ne révèle pas qui a un compte.
 */
export async function requestPasswordReset(email: string, ip: string | undefined): Promise<void> {
  const [account] = await withoutTenant((tx) =>
    tx.query<{ staff_id: string; merchant_id: string; disabled: boolean }>(
      'select staff_id, merchant_id, disabled from auth_find_staff($1)',
      [email],
    ),
  );
  if (!account || account.disabled) return;
  const token = await withTenant(account.merchant_id, async (tx) => {
    await audit(tx, { merchantId: account.merchant_id, staffId: account.staff_id, action: 'mot_de_passe.demande', ip });
    return createAuthToken(tx, {
      merchantId: account.merchant_id,
      staffId: account.staff_id,
      kind: 'reinitialisation',
      minutes: RESET_MINUTES,
    });
  });
  await sendMail({
    to: email,
    subject: `Nouveau mot de passe – ${config.appName}`,
    text: `Bonjour,\n\nVous avez demandé à changer votre mot de passe. Ce lien est valable 1 heure et ne sert qu'une fois.\n\nSi vous n'avez rien demandé, ignorez cet e-mail : votre mot de passe actuel reste valable.`,
    link: { label: 'Choisir un nouveau mot de passe', url: `${config.baseUrl}/reinitialisation/${token}` },
  });
}
