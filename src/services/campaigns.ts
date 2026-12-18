// Offres envoyées par le gérant : la carte de chaque client concerné affiche l'offre, son téléphone
// reçoit une notification (Apple Wallet, Google Wallet) et, s'il a donné son e-mail, un e-mail.
// Seuls les clients qui ont accepté de recevoir les offres sont concernés (consentement RGPD).
import { config } from '../config.js';
import { withTenant } from '../db/index.js';
import { sendMail } from '../lib/mail.js';
import {
  createCampaign,
  lastCampaignDate,
  setCampaignCounts,
  stopCampaign as stopCampaignRow,
  type Campaign,
  type Offer,
} from '../repo/campaigns.js';
import { assignCampaign, clearCampaign } from '../repo/customers.js';
import { getMerchant } from '../repo/merchants.js';
import { audit } from '../repo/staff.js';
import type { Customer, Merchant } from '../repo/types.js';
import * as google from '../wallet/google.js';
import { propagate } from './points.js';

/** Une offre par 24 heures au plus : au-delà, les clients se lassent et suppriment la carte. */
export const CAMPAIGN_GAP_HOURS = 24;
/** Brevo gratuit : 300 e-mails par jour, on en garde pour les mots de passe oubliés. */
export const MAX_CAMPAIGN_EMAILS = 250;

export class CampaignTooSoonError extends Error {
  constructor(readonly nextAt: Date) {
    super('Une offre a déjà été envoyée il y a moins de 24 heures');
  }
}

export interface CampaignInput {
  merchantId: string;
  staffId: string;
  title: string;
  body: string;
  target: Campaign['target'];
  inactiveDays: number | null;
  days: number;
  ip?: string;
}

/** Envois en cours (les tests attendent leur fin). */
const deliveries = new Set<Promise<void>>();
export const deliveriesDone = () => Promise.all([...deliveries]);

export async function sendCampaign(input: CampaignInput): Promise<{ campaign: Campaign; recipients: number }> {
  const result = await withTenant(input.merchantId, async (tx) => {
    // Un seul envoi à la fois par commerce (deux clics rapides n'envoient pas deux offres).
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`offre:${input.merchantId}`]);
    const last = await lastCampaignDate(tx);
    if (last && Date.now() - new Date(last).getTime() < CAMPAIGN_GAP_HOURS * 3_600_000) {
      throw new CampaignTooSoonError(new Date(new Date(last).getTime() + CAMPAIGN_GAP_HOURS * 3_600_000));
    }
    const campaign = await createCampaign(tx, input);
    const customers = await assignCampaign(tx, campaign.id, input.target === 'inactifs' ? input.inactiveDays : null);
    await setCampaignCounts(tx, campaign.id, { recipients: customers.length });
    await audit(tx, {
      merchantId: input.merchantId,
      staffId: input.staffId,
      action: 'offre.envoi',
      details: { titre: campaign.title, cible: campaign.target, jours_inactivite: campaign.inactive_days, destinataires: customers.length },
      ip: input.ip,
    });
    return { campaign: { ...campaign, recipients: customers.length }, customers, merchant: await getMerchant(tx) };
  });

  // Après l'enregistrement : notifications et e-mails, sans faire attendre le gérant.
  const delivery = deliver(result.merchant, result.campaign, result.customers)
    .catch((error: Error) => console.error('[Offres]', error.message))
    .finally(() => deliveries.delete(delivery));
  deliveries.add(delivery);
  return { campaign: result.campaign, recipients: result.customers.length };
}

const dateFr = (d: Date) =>
  new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'Europe/Paris' });

async function deliver(merchant: Merchant, campaign: Campaign, customers: Customer[]): Promise<void> {
  const offer: Offer = { id: campaign.id, title: campaign.title, body: campaign.body, ends_at: campaign.ends_at };
  let emails = 0;
  for (const customer of customers) {
    propagate(merchant, customer, offer);
    await google.notifyOffer(customer, offer);
    if (customer.email && emails < MAX_CAMPAIGN_EMAILS) {
      const card = `${config.baseUrl}/carte/${customer.token}`;
      try {
        await sendMail({
          to: customer.email,
          subject: `${merchant.name} : ${campaign.title}`,
          text:
            `Bonjour ${customer.first_name},\n\n${campaign.body}\n\nOffre valable jusqu’au ${dateFr(campaign.ends_at)}, ` +
            `sur présentation de votre carte de fidélité.\n\n` +
            `Vous recevez cet e-mail car vous avez accepté de recevoir les offres de ${merchant.name}. ` +
            `Pour ne plus les recevoir : ${card}/offres`,
          link: { label: 'Voir ma carte', url: card },
        });
        emails++;
      } catch (error) {
        console.error('[Offres] e-mail non envoyé :', (error as Error).message);
      }
    }
  }
  if (emails > 0) await withTenant(merchant.id, (tx) => setCampaignCounts(tx, campaign.id, { emails }));
}

/** Le gérant arrête une offre avant la fin : elle disparaît des cartes. */
export async function stopCampaign(merchantId: string, staffId: string, campaignId: string, ip?: string): Promise<boolean> {
  const result = await withTenant(merchantId, async (tx) => {
    if (!(await stopCampaignRow(tx, campaignId))) return null;
    const customers = await clearCampaign(tx, campaignId);
    await audit(tx, { merchantId, staffId, action: 'offre.arret', details: { offre: campaignId }, ip });
    return { customers, merchant: await getMerchant(tx) };
  });
  if (!result) return false;
  for (const customer of result.customers) {
    // Pas de push Apple ici : on ne dérange pas le client pour lui dire qu'une offre s'arrête.
    propagate(result.merchant, customer, null, { applePush: false });
  }
  return true;
}

