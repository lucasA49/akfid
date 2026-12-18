// Applique les fichiers db/migrations/*.sql qui ne l'ont pas encore été, dans l'ordre.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';

export interface MigrationTarget {
  exec(sql: string): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

const MIGRATIONS_DIR = path.join(ROOT, 'db', 'migrations');

export async function runMigrations(db: MigrationTarget): Promise<string[]> {
  await db.exec(`create table if not exists schema_migrations (
    name text primary key,
    applied_at timestamptz not null default now()
  )`);
  const done = new Set((await db.query('select name from schema_migrations')).map((r) => String(r.name)));
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await db.exec('begin');
    try {
      await db.exec(sql);
      await db.query('insert into schema_migrations (name) values ($1)', [file]);
      await db.exec('commit');
    } catch (error) {
      await db.exec('rollback');
      throw new Error(`Migration ${file} échouée : ${(error as Error).message}`);
    }
    applied.push(file);
  }
  return applied;
}
