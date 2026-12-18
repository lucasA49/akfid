// Connexion à la base et « enfermement » de chaque requête dans un commerce.
//
// Toutes les requêtes passent par une transaction qui :
//   1. prend le rôle limité « akfid_app » (impossible de contourner les verrous) ;
//   2. indique éventuellement le commerce courant (withTenant).
// Sans commerce indiqué, la base ne renvoie aucune donnée de commerce.
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { config } from '../config.js';
import { runMigrations, type MigrationTarget } from './migrate.js';

export const APP_ROLE = 'akfid_app';

export interface Tx {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

interface Driver {
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Transaction avec le compte propriétaire (voir withOwner). */
  ownerTransaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

let driver: Driver | null = null;

async function openPglite(): Promise<Driver> {
  if (config.pgliteDir !== 'memory://') fs.mkdirSync(path.dirname(config.pgliteDir), { recursive: true });
  const db = await PGlite.create(config.pgliteDir);
  await runMigrations({
    exec: async (sql) => {
      await db.exec(sql);
    },
    query: async (sql, params) => (await db.query<Record<string, unknown>>(sql, params)).rows,
  });
  return {
    transaction: (fn) =>
      db.transaction(async (raw) => {
        await raw.query(`set local role ${APP_ROLE}`);
        return fn({ query: async (sql, params) => (await raw.query(sql, params)).rows as never[] });
      }),
    ownerTransaction: (fn) =>
      db.transaction((raw) => fn({ query: async (sql, params) => (await raw.query(sql, params)).rows as never[] })),
    close: () => db.close(),
  };
}

async function openPostgres(): Promise<Driver> {
  // 1. Migrations avec le compte propriétaire.
  const owner = new pg.Client({ connectionString: config.migrationDatabaseUrl });
  await owner.connect();
  try {
    const target: MigrationTarget = {
      exec: async (sql) => {
        await owner.query(sql);
      },
      query: async (sql, params) => (await owner.query(sql, params)).rows,
    };
    await runMigrations(target);
  } finally {
    await owner.end();
  }

  // 2. Connexions de l'application.
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
  return {
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local role ${APP_ROLE}`);
        const result = await fn({ query: async (sql, params) => (await client.query(sql, params)).rows });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async ownerTransaction(fn) {
      const owner = new pg.Client({ connectionString: config.migrationDatabaseUrl });
      await owner.connect();
      try {
        await owner.query('begin');
        const result = await fn({ query: async (sql, params) => (await owner.query(sql, params)).rows });
        await owner.query('commit');
        return result;
      } catch (error) {
        await owner.query('rollback').catch(() => {});
        throw error;
      } finally {
        await owner.end();
      }
    },
    close: () => pool.end(),
  };
}

export async function initDb(): Promise<void> {
  if (driver) return;
  driver = config.databaseUrl ? await openPostgres() : await openPglite();
}

export async function closeDb(): Promise<void> {
  await driver?.close();
  driver = null;
}

function current(): Driver {
  if (!driver) throw new Error('Base non initialisée : appelez initDb() au démarrage.');
  return driver;
}

/** Requêtes SANS commerce : seules les fonctions de recherche dédiées renvoient quelque chose. */
export function withoutTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return current().transaction(fn);
}

/** Requêtes enfermées dans UN commerce : la base refuse tout le reste. */
export function withTenant<T>(merchantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return current().transaction(async (tx) => {
    await tx.query(`select set_config('app.merchant_id', $1, true)`, [merchantId]);
    return fn(tx);
  });
}

/**
 * Compte PROPRIÉTAIRE de la base, sans le rôle limité. Réservé aux commandes d'administration
 * lancées à la main (npm run admin) et aux tests. Le site ne l'utilise JAMAIS : un test le vérifie.
 */
export function withOwner<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return current().ownerTransaction(fn);
}

/** Code d'erreur PostgreSQL « valeur déjà utilisée ». */
export const isUniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
