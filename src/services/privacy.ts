// Données personnelles (RGPD) : chiffrement des coordonnées, effacement d'une carte,
// export des données d'un client, durée de conservation.
import { withTenant, withoutTenant } from '../db/index.js';
import { customerHistory, deleteCustomer, encryptPlainContacts, getCustomerByToken } from '../repo/customers.js';
import { getMerchant } from '../repo/merchants.js';
import { audit } from '../repo/staff.js';
import type { Customer } from '../repo/types.js';
import * as google from '../wallet/google.js';

/** Chiffre les téléphones et e-mails encore en clair (clients inscrits avant la phase 2). */
export async function encryptLegacyContacts(): Promise<number> {
  const merchants = await withoutTenant((tx) => tx.query<{ id: string }>('select contacts_to_encrypt() as id'));
  let total = 0;
  for (const { id } of merchants) total += await withTenant(id, (tx) => encryptPlainContacts(tx, id));
  if (total > 0) console.log(`[RGPD] coordonnées chiffrées pour ${total} client(s).`);
  return total;
}

/** Supprime les cartes sans aucun passage depuis 3 ans (durée fixée dans la base). */
export async function purgeInactiveCustomers(): Promise<number> {
  const rows = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string; removed: number }>('select * from purge_inactive_customers()'),
  );
  const total = rows.reduce((sum, r) => sum + r.removed, 0);
  if (total > 0) console.log(`[RGPD] ${total} carte(s) inactive(s) depuis 3 ans supprimée(s).`);
  return total;
}

/** Tâches de démarrage, puis la purge une fois par jour. */
export async function startPrivacyTasks(): Promise<void> {
  await encryptLegacyContacts();
  await purgeInactiveCustomers();
  const timer = setInterval(() => {
    purgeInactiveCustomers().catch((error: Error) => console.error('[RGPD]', error.message));
  }, 24 * 3_600_000);
  timer.unref();
}

/**
 * Efface une carte et tout son historique (droit à l'effacement), à la demande du client ou du gérant.
 * Le journal d'audit garde la trace de la suppression, sans aucune donnée personnelle.
 */
export async function eraseCustomer(input: {
  merchantId: string;
  customerId: string;
  by: 'client' | 'gerant';
  staffId?: string;
  ip?: string;
}): Promise<Customer | null> {
  const deleted = await withTenant(input.merchantId, async (tx) => {
    const customer = await deleteCustomer(tx, input.customerId);
    if (!customer) return null;
    await audit(tx, {
      merchantId: input.merchantId,
      staffId: input.staffId ?? null,
      action: 'client.suppression',
      details: { code: customer.code, demandee_par: input.by },
      ip: input.ip,
    });
    return customer;
  });
  if (deleted) void google.deactivateCustomer(deleted);
  return deleted;
}

/** Toutes les données d'un client, lisibles (droit d'accès et à la portabilité). */
export async function customerDataExport(merchantId: string, token: string) {
  return withTenant(merchantId, async (tx) => {
    const customer = await getCustomerByToken(tx, token);
    if (!customer) return null;
    const merchant = await getMerchant(tx);
    const history = await customerHistory(tx, customer.id, 10_000);
    return {
      exporte_le: new Date().toISOString(),
      commerce: merchant.name,
      carte: {
        prenom: customer.first_name,
        telephone: customer.phone,
        email: customer.email,
        code: customer.code,
        points: customer.points,
        accepte_les_offres: customer.marketing_optin,
        inscrit_le: new Date(customer.created_at).toISOString(),
      },
      historique: history.map((h) => ({
        date: new Date(h.created_at).toISOString(),
        points: h.delta,
        type: h.kind,
        note: h.note,
      })),
      conservation: 'La carte est supprimée automatiquement après 3 ans sans passage.',
    };
  });
}
