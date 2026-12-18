// Données de démonstration : un commerce, un gérant, un vendeur et quelques clients.
// Les mots de passe sont tirés au hasard à chaque lancement et affichés une seule fois ici.
import crypto from 'node:crypto';
import { closeDb, initDb, withTenant, withoutTenant } from '../src/db/index.js';
import { addPoints, createCustomer } from '../src/repo/customers.js';
import { createMerchant, updateMerchant } from '../src/repo/merchants.js';
import { createStaff, hashPassword } from '../src/repo/staff.js';
import { config } from '../src/config.js';
import { ensureSiteStopped } from './guard.js';

const GERANT = 'demo@exemple.fr';
const VENDEUR = 'vendeur@exemple.fr';
const randomPassword = () => crypto.randomBytes(9).toString('base64url');

await ensureSiteStopped();
await initDb();
const gerantPassword = randomPassword();
const vendeurPassword = randomPassword();

const [existing] = await withoutTenant((tx) =>
  tx.query<{ merchant_id: string }>('select merchant_id from auth_find_staff($1)', [GERANT]),
);

if (existing) {
  // Déjà créé : on donne simplement de nouveaux mots de passe.
  await withTenant(existing.merchant_id, async (tx) => {
    await tx.query('update staff set password_hash = $1 where email = $2', [hashPassword(gerantPassword), GERANT]);
    await tx.query('update staff set password_hash = $1 where email = $2', [hashPassword(vendeurPassword), VENDEUR]);
  });
  console.log('Le commerce de démonstration existait déjà : nouveaux mots de passe générés.');
} else {
  const merchantId = crypto.randomUUID();
  await withTenant(merchantId, async (tx) => {
    await createMerchant(tx, merchantId, 'Café Démo');
    await updateMerchant(tx, {
      name: 'Café Démo',
      color: '#7c3aed',
      textColor: '#ffffff',
      rewardPoints: 10,
      rewardLabel: 'Un café offert',
    });
    const gerant = await createStaff(tx, merchantId, { name: 'Sam', email: GERANT, password: gerantPassword, role: 'gerant' });
    await createStaff(tx, merchantId, { name: 'Léa', email: VENDEUR, password: vendeurPassword, role: 'vendeur' });
    const people = [
      { firstName: 'Camille', phone: '0611223344', email: null, points: 7 },
      { firstName: 'Yanis', phone: '0622334455', email: null, points: 3 },
      { firstName: 'Inès', phone: null, email: 'ines@exemple.fr', points: 10 },
      { firstName: 'Hugo', phone: '0633445566', email: 'hugo@exemple.fr', points: 0 },
    ];
    for (const person of people) {
      const customer = await createCustomer(tx, merchantId, { ...person, marketingOptin: person.points > 5 });
      if (person.points > 0) {
        await addPoints(tx, {
          merchantId,
          staffId: gerant?.id ?? null,
          customerId: customer.id,
          delta: person.points,
          kind: 'ajout',
          note: 'Données de démonstration',
        });
      }
    }
  });
  console.log('Commerce de démonstration « Café Démo » créé avec 4 clients.');
}

const [demo] = await withoutTenant((tx) =>
  tx.query<{ merchant_id: string }>('select merchant_id from auth_find_staff($1)', [GERANT]),
);
if (demo) {
  await withTenant(demo.merchant_id, (tx) =>
    tx.query('update staff set email_verified_at = coalesce(email_verified_at, now()) where email = any($1)', [[GERANT, VENDEUR]]),
  );
}

console.log(`
Connexion : ${config.baseUrl}/connexion
  Gérant  : ${GERANT}  /  ${gerantPassword}
  Vendeur : ${VENDEUR}  /  ${vendeurPassword}
(Ces mots de passe ne sont affichés qu'ici. Relancez « npm run demo » pour en obtenir de nouveaux.)`);
await closeDb();
