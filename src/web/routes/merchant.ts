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
import { merchantStats, setLogo, updateMerchant } from '../../repo/merchants.js';
import { audit, createStaff, listStaff, setStaffDisabled } from '../../repo/staff.js';
import { changePoints, refreshAllCards } from '../../services/points.js';
import { isPng } from '../../lib/png.js';
import { appleDeviceCount } from '../../wallet/apple.js';
import { requireRole, requireStaff } from '../auth.js';
import { firstError, pointsForm, settingsForm, staffForm, UUID } from '../forms.js';
import { messagePage, type Flash, type Viewer } from '../views/layout.js';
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
    return { customers: await listCustomers(tx, query), stats: await merchantStats(tx) };
  });
  if ('redirect' in data) return void res.redirect(`/espace/client/${data.redirect}`);
  res.send(views.dashboardPage({ viewer, query, customers: data.customers, stats: data.stats, enrollUrl: enrollUrl(viewer) }));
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
    await changePoints({ merchantId, staffId, customerId: customer.id, delta, kind: form.data.kind, note: form.data.note });
  } catch (error) {
    if (error instanceof InsufficientPointsError) return void back('solde');
    throw error;
  }
  back(form.data.kind, delta);
});

merchantRoutes.get('/scanner', (req, res) => {
  res.send(views.scannerPage(who(req).viewer));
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
  res.send(views.teamPage(viewer, await withTenant(merchantId, listStaff), flashFromQuery(req.query)));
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
