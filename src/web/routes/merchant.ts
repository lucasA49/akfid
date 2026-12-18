// Espace commerçant. Chaque requête est enfermée dans le commerce de la personne connectée :
// même avec l'identifiant d'un client d'un autre commerce, la base ne renvoie rien.
import express, { type Request } from 'express';
import QRCode from 'qrcode';
import { config } from '../../config.js';
import { withTenant } from '../../db/index.js';
import {
  customerHistory,
  getCustomer,
  getCustomerByCode,
  InsufficientPointsError,
  listCustomers,
} from '../../repo/customers.js';
import { capAlertsToday, merchantStats, pointsTodayByStaff, setLogo, updateMerchant } from '../../repo/merchants.js';
import {
  audit,
  createStaff,
  disableTotp,
  listStaff,
  setStaffDisabled,
  setTotpSecret,
  staffSecurity,
  useTotpStep,
} from '../../repo/staff.js';
import { sendVerificationEmail } from '../../services/account.js';
import { tooMany } from '../../lib/rate-limit.js';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../../lib/totp.js';
import { changePoints, DailyCapError, refreshAllCards } from '../../services/points.js';
import { isPng } from '../../lib/png.js';
import { appleDeviceCount } from '../../wallet/apple.js';
import { requireRole, requireStaff } from '../auth.js';
import { codeForm, firstError, pointsForm, settingsForm, staffForm, UUID } from '../forms.js';
import { APP_NAME, messagePage, type Flash, type Viewer } from '../views/layout.js';
import * as views from '../views/merchant.js';

export const merchantRoutes = express.Router();
merchantRoutes.use(requireStaff);

const qrSvg = (text: string) => QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
const enrollUrl = (viewer: Viewer) => `${config.baseUrl}/c/${viewer.merchant.slug}`;

/** Personne connectée (garantie par requireStaff). */
function who(req: Request) {
  const viewer = req.viewer!;
  const session = req.session!;
  return { viewer, merchantId: session.merchantId, staffId: session.staffId };
}

function flashFromQuery(query: Request['query']): Flash | null {
  const n = Number.parseInt(String(query.n ?? ''), 10);
  switch (query.msg) {
    case 'ajout':
      return { type: 'ok', text: `+${n} point${n > 1 ? 's' : ''} ajouté${n > 1 ? 's' : ''}. La carte du client est à jour.` };
    case 'recompense':
      return { type: 'ok', text: 'Récompense utilisée. La carte du client est à jour.' };
    case 'correction':
      return { type: 'ok', text: `Solde corrigé (${n > 0 ? '+' : ''}${n}). La carte du client est à jour.` };
    case 'solde':
      return { type: 'err', text: 'Solde insuffisant : le client n’a pas assez de points.' };
    case 'plafond':
      return {
        type: 'err',
        text:
          n > 0
            ? `Plafond du jour : vous pouvez encore donner ${n} point${n > 1 ? 's' : ''} aujourd’hui. Demandez au gérant pour plus.`
            : 'Plafond du jour atteint : vous ne pouvez plus donner de points aujourd’hui. Demandez au gérant.',
      };
    case 'invalide':
      return { type: 'err', text: 'Nombre de points invalide.' };
    case 'reglages':
      return { type: 'ok', text: 'Réglages enregistrés. Les cartes de vos clients se mettent à jour.' };
    case 'logo':
      return { type: 'err', text: 'Le logo doit être une image PNG de moins de 1 Mo.' };
    case 'bienvenue':
      return { type: 'ok', text: 'Bienvenue ! Personnalisez votre carte, puis imprimez votre affiche QR.' };
    case 'vendeur':
      return { type: 'ok', text: 'Compte vendeur créé.' };
    case 'equipe':
      return { type: 'ok', text: 'Équipe mise à jour.' };
    case '2fa':
      return { type: 'ok', text: 'Double vérification activée. Gardez votre application d’authentification.' };
    case '2fa_off':
      return { type: 'ok', text: 'Double vérification désactivée.' };
    case 'email_envoye':
      return { type: 'ok', text: 'E-mail de confirmation envoyé. Pensez à regarder dans les indésirables.' };
    default:
      return null;
  }
}

// ---------- Clients ----------

merchantRoutes.get('/', async (req, res) => {
  const { viewer, merchantId } = who(req);
  const query = String(req.query.q ?? '').trim().slice(0, 80);
  const data = await withTenant(merchantId, async (tx) => {
    // Un code exact (scanné ou tapé) ouvre directement la fiche du client.
    const byCode = /^[A-Za-z0-9]{6}$/.test(query) ? await getCustomerByCode(tx, query) : undefined;
    if (byCode) return { redirect: byCode.id };
    return {
      customers: await listCustomers(tx, query),
      stats: await merchantStats(tx),
      capAlerts: viewer.role === 'gerant' ? await capAlertsToday(tx) : [],
    };
  });
  if ('redirect' in data) return void res.redirect(`/espace/client/${data.redirect}`);
  res.send(
    views.dashboardPage({
      viewer,
      query,
      customers: data.customers,
      stats: data.stats,
      capAlerts: data.capAlerts,
      enrollUrl: enrollUrl(viewer),
      flash: flashFromQuery(req.query),
    }),
  );
});

merchantRoutes.get('/client/:id', async (req, res) => {
  const { viewer, merchantId } = who(req);
  const customer = UUID.test(req.params.id) ? await withTenant(merchantId, (tx) => getCustomer(tx, req.params.id)) : undefined;
  if (!customer) {
    return void res.status(404).send(messagePage({ title: 'Client introuvable', text: 'Ce client n’existe pas.', viewer }));
  }
  const history = await withTenant(merchantId, (tx) => customerHistory(tx, customer.id));
  res.send(
    views.customerPage({
      viewer,
      customer,
      history,
      flash: flashFromQuery(req.query),
      appleDevices: await appleDeviceCount(merchantId, customer.token),
      cardQrSvg: await qrSvg(`${config.baseUrl}/carte/${customer.token}`),
    }),
  );
});

// Le commerçant (ou un vendeur) ajoute ou retire des points à la main.
merchantRoutes.post('/client/:id/points', async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const customer = UUID.test(req.params.id) ? await withTenant(merchantId, (tx) => getCustomer(tx, req.params.id)) : undefined;
  if (!customer) return void res.sendStatus(404);
  const back = (msg: string, n?: number) =>
    res.redirect(`/espace/client/${customer.id}?msg=${msg}${n !== undefined ? `&n=${n}` : ''}`);

  const form = pointsForm.safeParse(req.body ?? {});
  if (!form.success) return void back('invalide');
  if (form.data.kind === 'correction' && viewer.role !== 'gerant') {
    return void res.status(403).send(messagePage({ title: 'Accès réservé', text: 'Seul le gérant peut corriger un solde.', viewer }));
  }
  const delta = form.data.kind === 'recompense' ? -viewer.merchant.reward_points : form.data.delta;

  try {
    await changePoints({
      merchantId,
      staffId,
      role: viewer.role,
      customerId: customer.id,
      delta,
      kind: form.data.kind,
      note: form.data.note,
    });
  } catch (error) {
    if (error instanceof InsufficientPointsError) return void back('solde');
    if (error instanceof DailyCapError) {
      // Trace pour le gérant : il voit l'alerte sur son tableau de bord.
      await withTenant(merchantId, (tx) =>
        audit(tx, { merchantId, staffId, action: 'points.plafond', details: { demande: delta, reste: error.remaining }, ip: req.ip }),
      );
      return void back('plafond', error.remaining);
    }
    throw error;
  }
  back(form.data.kind, delta);
});

merchantRoutes.get('/scanner', (req, res) => {
  res.send(views.scannerPage(who(req).viewer));
});

// ---------- Mon compte : double vérification, adresse e-mail ----------

const twoFactorRequired = (viewer: Viewer) => config.gerantTwoFactorRequired && viewer.role === 'gerant';

async function securityView(req: Request, flash: Flash | null) {
  const { viewer, merchantId, staffId } = who(req);
  if (viewer.totpEnabled) return views.securityPage(viewer, { flash, required: twoFactorRequired(viewer) });
  // Pas encore activée : on prépare une clé et on l'affiche en QR code.
  const secret = await withTenant(merchantId, async (tx) => {
    const me = await staffSecurity(tx, staffId);
    if (me?.totp_secret) return me.totp_secret;
    const fresh = newTotpSecret();
    await setTotpSecret(tx, staffId, fresh);
    return fresh;
  });
  const qrSvg = await QRCode.toString(otpauthUrl(APP_NAME, viewer.email, secret), { type: 'svg', margin: 1 });
  return views.securityPage(viewer, { flash, required: twoFactorRequired(viewer), setup: { qrSvg, secret } });
}

merchantRoutes.get('/securite', async (req, res) => {
  res.set('Cache-Control', 'no-store').send(await securityView(req, flashFromQuery(req.query)));
});

merchantRoutes.post('/securite/activer', async (req, res) => {
  const { merchantId, staffId } = who(req);
  const form = codeForm.safeParse(req.body ?? {});
  const enabled =
    form.success &&
    !tooMany(`2fa-setup|${staffId}`, 10, 15 * 60_000) &&
    (await withTenant(merchantId, async (tx) => {
      const me = await staffSecurity(tx, staffId);
      if (!me?.totp_secret || me.totp_enabled) return false;
      const step = verifyTotp(me.totp_secret, form.data.code, me.totp_last_step);
      if (step === null || !(await useTotpStep(tx, staffId, step))) return false;
      await audit(tx, { merchantId, staffId, action: 'securite.2fa_activation', ip: req.ip });
      return true;
    }));
  if (!enabled) {
    const text = 'Code incorrect. Vérifiez que l’heure de votre téléphone est juste, puis tapez le nouveau code.';
    return void res.status(400).send(await securityView(req, { type: 'err', text }));
  }
  res.redirect('/espace/securite?msg=2fa');
});

merchantRoutes.post('/securite/desactiver', async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  if (twoFactorRequired(viewer)) {
    return void res
      .status(403)
      .send(messagePage({ title: 'Impossible', text: 'La double vérification est obligatoire pour les gérants.', viewer }));
  }
  await withTenant(merchantId, async (tx) => {
    await disableTotp(tx, staffId);
    await audit(tx, { merchantId, staffId, action: 'securite.2fa_desactivation', ip: req.ip });
  });
  res.redirect('/espace/securite?msg=2fa_off');
});

merchantRoutes.post('/securite/email', async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  if (!viewer.emailVerified && !tooMany(`verify-mail|${staffId}`, 3, 3_600_000)) {
    await sendVerificationEmail({ merchantId, staffId, email: viewer.email }).catch((error: Error) =>
      console.error('[E-mail]', error.message),
    );
  }
  res.redirect('/espace/securite?msg=email_envoye');
});

// ---------- Réservé au gérant ----------

merchantRoutes.get('/affiche', requireRole('gerant'), async (req, res) => {
  const { viewer } = who(req);
  const url = enrollUrl(viewer);
  res.send(views.posterPage(viewer, await qrSvg(url), url));
});

merchantRoutes.get('/reglages', requireRole('gerant'), (req, res) => {
  res.send(views.settingsPage(who(req).viewer, flashFromQuery(req.query)));
});

merchantRoutes.post('/reglages', requireRole('gerant'), async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const form = settingsForm.safeParse(req.body ?? {});
  if (!form.success) {
    return void res.status(400).send(views.settingsPage(viewer, { type: 'err', text: 'Réglages invalides.' }));
  }
  const values = form.data;

  let logo: Buffer | null | undefined; // undefined = ne pas toucher au logo
  let msg = 'reglages';
  if (values.remove_logo) {
    logo = null;
  } else if (values.logo_data?.startsWith('data:image/png;base64,')) {
    const png = Buffer.from(values.logo_data.slice('data:image/png;base64,'.length), 'base64');
    if (isPng(png) && png.length <= 1024 * 1024) logo = png;
    else msg = 'logo';
  }

  await withTenant(merchantId, async (tx) => {
    await updateMerchant(tx, {
      name: values.name,
      color: values.color,
      textColor: values.text_color,
      rewardPoints: values.reward_points,
      rewardLabel: values.reward_label,
      dailyCap: values.daily_cap,
    });
    if (logo !== undefined) await setLogo(tx, logo);
    await audit(tx, { merchantId, staffId, action: 'reglages.modification', ip: req.ip });
  });

  // Les cartes déjà installées sont rafraîchies en arrière-plan.
  refreshAllCards(merchantId).catch((error: Error) => console.error('[Rafraîchissement]', error.message));
  res.redirect(`/espace/reglages?msg=${msg}`);
});

merchantRoutes.get('/equipe', requireRole('gerant'), async (req, res) => {
  const { viewer, merchantId } = who(req);
  const { staff, today } = await withTenant(merchantId, async (tx) => ({
    staff: await listStaff(tx),
    today: await pointsTodayByStaff(tx),
  }));
  res.send(views.teamPage(viewer, staff, flashFromQuery(req.query), today));
});

merchantRoutes.post('/equipe', requireRole('gerant'), async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const form = staffForm.safeParse(req.body ?? {});
  const fail = async (text: string) =>
    res.status(400).send(views.teamPage(viewer, await withTenant(merchantId, listStaff), { type: 'err', text }));
  if (!form.success) return void (await fail(firstError(form.error)));

  const created = await withTenant(merchantId, async (tx) => {
    const staff = await createStaff(tx, merchantId, { ...form.data, role: 'vendeur' });
    if (staff) {
      await audit(tx, { merchantId, staffId, action: 'equipe.ajout', details: { vendeur: staff.id }, ip: req.ip });
    }
    return staff;
  });
  if (!created) return void (await fail('Un compte existe déjà avec cet e-mail.'));
  res.redirect('/espace/equipe?msg=vendeur');
});

merchantRoutes.post('/equipe/:id/:action', requireRole('gerant'), async (req, res) => {
  const { merchantId, staffId } = who(req);
  const id = String(req.params.id);
  const action = String(req.params.action);
  if (!UUID.test(id) || !['activer', 'desactiver'].includes(action)) return void res.sendStatus(404);
  const changed = await withTenant(merchantId, async (tx) => {
    const ok = await setStaffDisabled(tx, id, action === 'desactiver');
    if (ok) await audit(tx, { merchantId, staffId, action: `equipe.${action}`, details: { vendeur: id }, ip: req.ip });
    return ok;
  });
  if (!changed) return void res.sendStatus(404);
  res.redirect('/espace/equipe?msg=equipe');
});
