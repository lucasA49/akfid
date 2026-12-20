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
import { capAlertsToday, merchantStats, pointsTodayByStaff, setLogo, updateMerchant, updatePosRule } from '../../repo/merchants.js';
import type { PosProvider } from '../../repo/types.js';
import { notifyManagers } from '../../lib/push.js';
import { checkoutUrl, hasPro, portalUrl, StripeError } from '../../services/billing.js';
import {
  AlreadyLinkedError,
  authorizeUrl,
  checkOauthState,
  connect,
  disconnect,
  hasConnection,
  listConnections,
  oauthState,
  POS_PROVIDERS,
  providerEnabled,
  waitForTicket,
} from '../../services/pos.js';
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
import { requirePro, requireRole, requireStaff } from '../auth.js';
import {
  campaignForm,
  codeForm,
  confirmForm,
  firstError,
  planForm,
  pointsForm,
  posRuleForm,
  settingsForm,
  staffForm,
  UUID,
} from '../forms.js';
import { audienceCounts, exportCustomers } from '../../repo/customers.js';
import { lastCampaignDate, listCampaigns } from '../../repo/campaigns.js';
import { insights } from '../../repo/stats.js';
import { CAMPAIGN_GAP_HOURS, CampaignTooSoonError, sendCampaign, stopCampaign } from '../../services/campaigns.js';
import { eraseCustomer } from '../../services/privacy.js';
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
    case 'offre':
      return {
        type: 'ok',
        text: n > 0 ? `Offre envoyée à ${n} client${n > 1 ? 's' : ''}. Leurs cartes affichent l’offre.` : 'Offre enregistrée, mais aucun client n’est concerné pour l’instant.',
      };
    case 'offre_arretee':
      return { type: 'ok', text: 'Offre arrêtée : elle disparaît des cartes.' };
    case 'client_supprime':
      return { type: 'ok', text: 'Client supprimé, avec tout son historique.' };
    case 'caisse_ok':
      return { type: 'ok', text: `Ticket associé : +${n} point${n > 1 ? 's' : ''}. La carte du client est à jour.` };
    case 'caisse_zero':
      return { type: 'ok', text: 'Ticket associé, mais son montant ne donne aucun point avec votre règle.' };
    case 'caisse_attente':
      return { type: 'ok', text: 'En attente du paiement : encaissez le client, les points arriveront tout seuls (10 minutes).' };
    case 'caisse_reliee':
      return { type: 'ok', text: 'Caisse reliée. Les paiements arrivent maintenant dans AKFID.' };
    case 'caisse_deliee':
      return { type: 'ok', text: 'Caisse déliée.' };
    case 'caisse_regle':
      return { type: 'ok', text: 'Règle de calcul enregistrée.' };
    case 'caisse_refus':
      return { type: 'err', text: 'Connexion annulée : la caisse n’a pas été reliée.' };
    case 'caisse_erreur':
      return { type: 'err', text: 'La caisse n’a pas pu être reliée. Réessayez dans un instant.' };
    case 'caisse_prise':
      return { type: 'err', text: 'Ce compte de caisse est déjà relié à un autre commerce.' };
    case 'merci':
      return { type: 'ok', text: 'Merci ! Votre abonnement est enregistré (la confirmation peut prendre quelques secondes).' };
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
  const { history, pos } = await withTenant(merchantId, async (tx) => ({
    history: await customerHistory(tx, customer.id),
    pos: hasPro(viewer.merchant) && (await hasConnection(tx)),
  }));
  res.send(
    views.customerPage({
      viewer,
      customer,
      history,
      pos,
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
      void notifyManagers(merchantId, { title: 'Plafond atteint', body: `${viewer.name} a atteint son plafond de points du jour.` });
      return void back('plafond', error.remaining);
    }
    throw error;
  }
  back(form.data.kind, delta);
});

merchantRoutes.get('/scanner', (req, res) => {
  res.send(views.scannerPage(who(req).viewer));
});

// Caisse reliée : le client est scanné, ses points viendront du montant payé à la caisse.
merchantRoutes.post('/client/:id/caisse', requirePro, async (req, res) => {
  const { merchantId, staffId } = who(req);
  const id = String(req.params.id);
  const customer = UUID.test(id) ? await withTenant(merchantId, (tx) => getCustomer(tx, id)) : undefined;
  if (!customer) return void res.sendStatus(404);
  if (!(await withTenant(merchantId, hasConnection))) return void res.redirect(`/espace/client/${customer.id}`);
  const result = await waitForTicket(merchantId, staffId, customer.id);
  const msg = !result.matched ? 'caisse_attente' : result.points > 0 ? `caisse_ok&n=${result.points}` : 'caisse_zero';
  res.redirect(`/espace/client/${customer.id}?msg=${msg}`);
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

// Droit à l'effacement : le client a demandé au commerçant de supprimer sa carte.
merchantRoutes.post('/client/:id/supprimer', requireRole('gerant'), async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const id = String(req.params.id);
  if (!UUID.test(id)) return void res.sendStatus(404);
  if (!confirmForm.safeParse(req.body ?? {}).success) {
    return void res.status(400).send(messagePage({ title: 'Non supprimé', text: 'Cochez la case pour confirmer la suppression.', viewer }));
  }
  const deleted = await eraseCustomer({ merchantId, customerId: id, by: 'gerant', staffId, ip: req.ip });
  if (!deleted) return void res.sendStatus(404);
  res.redirect('/espace?msg=client_supprime');
});

// Export de tous les clients, lisible par Excel (séparateur « ; », accents conservés).
const csvCell = (value: unknown) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // pas de formule exécutée à l'ouverture dans Excel
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const isoDay = (d: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

merchantRoutes.get('/export/clients.csv', requireRole('gerant'), async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const rows = await withTenant(merchantId, async (tx) => {
    const list = await exportCustomers(tx);
    await audit(tx, { merchantId, staffId, action: 'export.clients', details: { clients: list.length }, ip: req.ip });
    return list;
  });
  const header = ['Prénom', 'Téléphone', 'E-mail', 'Code', 'Points', 'Passages', 'Accepte les offres', 'Inscrit le', 'Dernier passage'];
  const lines = rows.map((c) =>
    [c.first_name, c.phone, c.email, c.code, c.points, c.visits, c.marketing_optin ? 'oui' : 'non', isoDay(c.created_at), isoDay(c.last_visit)]
      .map(csvCell)
      .join(';'),
  );
  res
    .set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="clients-${viewer.merchant.slug}-${isoDay(new Date())}.csv"`,
      'Cache-Control': 'no-store',
    })
    .send(`\uFEFF${[header.join(';'), ...lines].join('\r\n')}\r\n`);
});

merchantRoutes.get('/statistiques', requireRole('gerant'), requirePro, async (req, res) => {
  const { viewer, merchantId } = who(req);
  res.send(views.statsPage(viewer, await withTenant(merchantId, insights)));
});

async function offersView(req: Request, flash: Flash | null, values?: Parameters<typeof views.offersPage>[0]['values']) {
  const { viewer, merchantId } = who(req);
  const data = await withTenant(merchantId, async (tx) => ({
    audience: await audienceCounts(tx),
    campaigns: await listCampaigns(tx),
    last: await lastCampaignDate(tx),
  }));
  const nextAt = data.last ? new Date(new Date(data.last).getTime() + CAMPAIGN_GAP_HOURS * 3_600_000) : null;
  return views.offersPage({ viewer, flash, audience: data.audience, campaigns: data.campaigns, nextAt, values });
}

merchantRoutes.get('/offres', requireRole('gerant'), requirePro, async (req, res) => {
  const target = req.query.cible === 'inactifs' ? 'inactifs' : 'tous';
  res.send(await offersView(req, flashFromQuery(req.query), { target }));
});

merchantRoutes.post('/offres', requireRole('gerant'), requirePro, async (req, res) => {
  const { merchantId, staffId } = who(req);
  const body = req.body ?? {};
  const values = {
    title: String(body.title ?? ''),
    body: String(body.body ?? ''),
    target: String(body.target ?? 'tous'),
    inactive_days: Number(body.inactive_days) || null,
    days: Number(body.days) || 7,
  };
  const form = campaignForm.safeParse(body);
  if (!form.success) return void res.status(400).send(await offersView(req, { type: 'err', text: firstError(form.error) }, values));
  try {
    const { recipients } = await sendCampaign({
      merchantId,
      staffId,
      title: form.data.title,
      body: form.data.body,
      target: form.data.target,
      inactiveDays: form.data.inactive_days,
      days: form.data.days,
      ip: req.ip,
    });
    res.redirect(`/espace/offres?msg=offre&n=${recipients}`);
  } catch (error) {
    if (!(error instanceof CampaignTooSoonError)) throw error;
    res.status(429).send(await offersView(req, { type: 'err', text: 'Une offre a déjà été envoyée il y a moins de 24 heures.' }, values));
  }
});

merchantRoutes.post('/offres/:id/arreter', requireRole('gerant'), async (req, res) => {
  const { merchantId, staffId } = who(req);
  const id = String(req.params.id);
  if (!UUID.test(id)) return void res.sendStatus(404);
  await stopCampaign(merchantId, staffId, id, req.ip);
  res.redirect('/espace/offres?msg=offre_arretee');
});

// ---------- Abonnement (Stripe) ----------

merchantRoutes.get('/abonnement', requireRole('gerant'), (req, res) => {
  res.set('Cache-Control', 'no-store').send(views.billingPage(who(req).viewer, flashFromQuery(req.query)));
});

merchantRoutes.post('/abonnement/choisir', requireRole('gerant'), async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const form = planForm.safeParse(req.body ?? {});
  if (!config.stripe.enabled || !form.success) return void res.redirect('/espace/abonnement');
  // Déjà abonné : changer de formule se fait dans l'espace Stripe (pas de second abonnement).
  if (viewer.merchant.billing_status === 'actif' || viewer.merchant.billing_status === 'impaye') {
    return void res.redirect(303, await portalUrl(viewer.merchant));
  }
  try {
    const url = await checkoutUrl(viewer.merchant, form.data.plan, viewer.email);
    await withTenant(merchantId, (tx) =>
      audit(tx, { merchantId, staffId, action: 'abonnement.paiement_ouvert', details: { formule: form.data.plan }, ip: req.ip }),
    );
    res.redirect(303, url);
  } catch (error) {
    if (!(error instanceof StripeError)) throw error;
    console.error('[Stripe]', error.message);
    res.status(502).send(views.billingPage(viewer, { type: 'err', text: 'Le paiement n’a pas pu s’ouvrir. Réessayez dans un instant.' }));
  }
});

merchantRoutes.post('/abonnement/portail', requireRole('gerant'), async (req, res) => {
  const { viewer } = who(req);
  if (!config.stripe.enabled || !viewer.merchant.stripe_customer_id) return void res.redirect('/espace/abonnement');
  try {
    res.redirect(303, await portalUrl(viewer.merchant));
  } catch (error) {
    if (!(error instanceof StripeError)) throw error;
    console.error('[Stripe]', error.message);
    res.status(502).send(views.billingPage(viewer, { type: 'err', text: 'Votre espace de paiement n’a pas pu s’ouvrir. Réessayez.' }));
  }
});

// ---------- Caisse (SumUp, Zettle, Square) ----------

const isProvider = (value: string): value is PosProvider => value in POS_PROVIDERS;

merchantRoutes.get('/caisse', requireRole('gerant'), requirePro, async (req, res) => {
  const { viewer, merchantId } = who(req);
  const connections = await withTenant(merchantId, listConnections);
  res.send(views.posPage(viewer, connections, flashFromQuery(req.query)));
});

merchantRoutes.post('/caisse/relier/:provider', requireRole('gerant'), requirePro, (req, res) => {
  const provider = String(req.params.provider);
  if (!isProvider(provider) || !providerEnabled(provider)) return void res.redirect('/espace/caisse');
  res.redirect(303, authorizeUrl(provider, oauthState(req.session!.csrf, provider)));
});

// Retour depuis la page du fournisseur de caisse (le gérant a autorisé, ou refusé).
merchantRoutes.get('/caisse/retour/:provider', requireRole('gerant'), requirePro, async (req, res) => {
  const { viewer, merchantId, staffId } = who(req);
  const provider = String(req.params.provider);
  const code = String(req.query.code ?? '');
  const state = String(req.query.state ?? '');
  if (!isProvider(provider) || !providerEnabled(provider) || !code || !checkOauthState(req.session!.csrf, provider, state)) {
    return void res.redirect('/espace/caisse?msg=caisse_refus');
  }
  try {
    await connect({ merchantId, staffId, provider, code: code.slice(0, 500), contactEmail: viewer.email, ip: req.ip });
    res.redirect('/espace/caisse?msg=caisse_reliee');
  } catch (error) {
    if (error instanceof AlreadyLinkedError) return void res.redirect('/espace/caisse?msg=caisse_prise');
    console.error('[Caisse]', (error as Error).message);
    res.redirect('/espace/caisse?msg=caisse_erreur');
  }
});

merchantRoutes.post('/caisse/:provider/delier', requireRole('gerant'), async (req, res) => {
  const { merchantId, staffId } = who(req);
  const provider = String(req.params.provider);
  if (!isProvider(provider)) return void res.sendStatus(404);
  await disconnect(merchantId, staffId, provider, req.ip);
  res.redirect('/espace/caisse?msg=caisse_deliee');
});

merchantRoutes.post('/caisse/regle', requireRole('gerant'), requirePro, async (req, res) => {
  const { merchantId, staffId } = who(req);
  const form = posRuleForm.safeParse(req.body ?? {});
  if (!form.success) return void res.redirect('/espace/caisse');
  await withTenant(merchantId, async (tx) => {
    await updatePosRule(tx, {
      mode: form.data.pos_mode,
      eurosPerPoint: form.data.pos_euros_per_point,
      pointsPerVisit: form.data.pos_points_per_visit,
    });
    await audit(tx, { merchantId, staffId, action: 'caisse.regle', details: form.data, ip: req.ip });
  });
  res.redirect('/espace/caisse?msg=caisse_regle');
});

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
