// Le test le plus important : un commerce ne peut JAMAIS voir ni modifier les données d'un autre,
// même si le code de l'application oubliait un filtre. C'est la base de données qui l'interdit.
import './setup-env.js';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { closeDb, initDb, withTenant, withoutTenant } from '../src/db/index.js';
import { addPoints, createCustomer, getCustomer, listCustomers } from '../src/repo/customers.js';
import { createMerchant } from '../src/repo/merchants.js';
import { createStaff } from '../src/repo/staff.js';
import type { Customer } from '../src/repo/types.js';

const A = crypto.randomUUID();
const B = crypto.randomUUID();
let clientA: Customer;
let clientB: Customer;

before(async () => {
  await initDb();
  for (const [id, name] of [
    [A, 'Boulangerie A'],
    [B, 'Pizzeria B'],
  ] as const) {
    await withTenant(id, async (tx) => {
      await createMerchant(tx, id, name);
      await createStaff(tx, id, { name: 'Gérant', email: `gerant-${id}@exemple.fr`, password: 'motdepasse-test', role: 'gerant' });
    });
  }
  clientA = await withTenant(A, (tx) =>
    createCustomer(tx, A, { firstName: 'Alice', phone: '0600000001', email: null, marketingOptin: false }),
  );
  clientB = await withTenant(B, (tx) =>
    createCustomer(tx, B, { firstName: 'Bruno', phone: '0600000002', email: null, marketingOptin: false }),
  );
  await withTenant(B, (tx) =>
    addPoints(tx, { merchantId: B, staffId: null, customerId: clientB.id, delta: 5, kind: 'ajout', note: null }),
  );
});

after(closeDb);

describe('verrou par commerce (Row-Level Security)', () => {
  test('sans commerce indiqué, la base ne renvoie rien', async () => {
    await withoutTenant(async (tx) => {
      for (const table of ['merchants', 'staff', 'sessions', 'customers', 'transactions', 'apple_registrations', 'audit_log']) {
        const rows = await tx.query(`select * from ${table}`);
        assert.equal(rows.length, 0, `la table ${table} ne doit rien montrer sans commerce`);
      }
    });
  });

  test('chaque commerce ne voit que ses propres données', async () => {
    const seenByA = await withTenant(A, async (tx) => ({
      merchants: await tx.query<{ id: string }>('select id from merchants'),
      customers: await listCustomers(tx, ''),
      staff: await tx.query('select * from staff'),
      transactions: await tx.query('select * from transactions'),
    }));
    assert.deepEqual(
      seenByA.merchants.map((m) => m.id),
      [A],
    );
    assert.deepEqual(
      seenByA.customers.map((c) => c.first_name),
      ['Alice'],
    );
    assert.equal(seenByA.staff.length, 1);
    assert.equal(seenByA.transactions.length, 0, 'les points de B sont invisibles pour A');
  });

  test("A ne peut pas lire un client de B, même avec son identifiant exact", async () => {
    assert.equal(await withTenant(A, (tx) => getCustomer(tx, clientB.id)), undefined);
    const byToken = await withTenant(A, (tx) => tx.query('select * from customers where token = $1', [clientB.token]));
    assert.equal(byToken.length, 0);
  });

  test("A ne peut pas modifier ni supprimer un client de B", async () => {
    const updated = await withTenant(A, (tx) =>
      tx.query('update customers set points = 999 where id = $1 returning id', [clientB.id]),
    );
    assert.equal(updated.length, 0);
    const deleted = await withTenant(A, (tx) => tx.query('delete from customers where id = $1 returning id', [clientB.id]));
    assert.equal(deleted.length, 0);
    const stillB = await withTenant(B, (tx) => getCustomer(tx, clientB.id));
    assert.equal(stillB?.points, 5);
  });

  test("A ne peut pas ajouter de points à un client de B", async () => {
    await assert.rejects(
      withTenant(A, (tx) =>
        addPoints(tx, { merchantId: A, staffId: null, customerId: clientB.id, delta: 50, kind: 'ajout', note: null }),
      ),
      /Solde insuffisant/, // la ligne est invisible : aucune mise à jour possible
    );
    const stillB = await withTenant(B, (tx) => getCustomer(tx, clientB.id));
    assert.equal(stillB?.points, 5);
  });

  test("A ne peut pas créer de données au nom de B", async () => {
    await assert.rejects(
      withTenant(A, (tx) =>
        tx.query(`insert into customers (merchant_id, token, code, auth_token, first_name) values ($1, 'tok-intrus-123456', 'ZZZZZZ', 'x', 'Intrus')`, [B]),
      ),
      /row-level security/,
    );
    await assert.rejects(
      withTenant(A, (tx) =>
        tx.query(`insert into transactions (merchant_id, customer_id, delta, kind) values ($1, $2, 100, 'ajout')`, [B, clientB.id]),
      ),
      /row-level security/,
    );
    await assert.rejects(
      withTenant(A, (tx) => tx.query(`insert into audit_log (merchant_id, action) values ($1, 'faux')`, [B])),
      /row-level security/,
    );
  });

  test("A ne peut pas déplacer un de ses clients chez B", async () => {
    await assert.rejects(
      withTenant(A, (tx) => tx.query('update customers set merchant_id = $1 where id = $2', [B, clientA.id])),
      /row-level security/,
    );
  });

  test("un identifiant de commerce inventé ne donne accès à rien", async () => {
    const rows = await withTenant(crypto.randomUUID(), (tx) => tx.query('select * from customers'));
    assert.equal(rows.length, 0);
  });
});

describe("l'historique et le journal d'audit ne peuvent pas être falsifiés", () => {
  test("impossible de modifier ou d'effacer l'historique des points", async () => {
    await assert.rejects(withTenant(B, (tx) => tx.query('update transactions set delta = 1000')), /permission denied/);
    await assert.rejects(withTenant(B, (tx) => tx.query('delete from transactions')), /permission denied/);
  });

  test("impossible de modifier ou d'effacer le journal d'audit", async () => {
    await assert.rejects(withTenant(B, (tx) => tx.query(`update audit_log set action = 'x'`)), /permission denied/);
    await assert.rejects(withTenant(B, (tx) => tx.query('delete from audit_log')), /permission denied/);
  });

  test("impossible de supprimer un commerce depuis l'application", async () => {
    await assert.rejects(withTenant(B, (tx) => tx.query('delete from merchants')), /permission denied/);
  });
});

describe('garde-fous de la structure', () => {
  test('toutes les tables ont le verrou activé (y compris les futures)', async () => {
    const tables = await withoutTenant((tx) =>
      tx.query<{ relname: string; relrowsecurity: boolean }>(
        `select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r' and c.relname <> 'schema_migrations'`,
      ),
    );
    assert.ok(tables.length >= 7);
    for (const table of tables) assert.ok(table.relrowsecurity, `la table ${table.relname} doit avoir le verrou (RLS)`);
  });

  test("le rôle de l'application ne peut pas contourner les verrous", async () => {
    const [role] = await withoutTenant((tx) =>
      tx.query<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>(
        'select current_user, rolsuper, rolbypassrls from pg_roles where rolname = current_user',
      ),
    );
    assert.equal(role?.current_user, 'akfid_app');
    assert.equal(role?.rolsuper, false);
    assert.equal(role?.rolbypassrls, false);
  });

  test("l'application ne peut pas lire la table des migrations ni créer de table", async () => {
    await assert.rejects(withoutTenant((tx) => tx.query('select * from schema_migrations')), /permission denied/);
    await assert.rejects(withoutTenant((tx) => tx.query('create table pirate (id int)')), /permission denied/);
  });

  test('les recherches entre commerces ne renvoient que le strict nécessaire', async () => {
    const [card] = await withoutTenant((tx) =>
      tx.query<{ merchant_id: string }>('select find_card_merchant($1) as merchant_id', [clientB.token]),
    );
    assert.equal(card?.merchant_id, B);
    const [unknown] = await withoutTenant((tx) =>
      tx.query<{ merchant_id: string | null }>('select find_card_merchant($1) as merchant_id', ['inexistant']),
    );
    assert.equal(unknown?.merchant_id, null);
  });
});
