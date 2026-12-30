import { readdir, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { APP_DIR } from './config.js';

/** Opens Postgres (DATABASE_URL) or, with no setup, an embedded Postgres in the data folder.
 *  Both give { query(sql, params) -> rows, tx(fn), close() }. */
export async function openDb({ databaseUrl, pgliteDir }) {
  const db = databaseUrl ? await openPg(databaseUrl) : await openPglite(pgliteDir);
  await migrate(db);
  return db;
}

async function openPg(url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 20000 });
  pool.on('error', (e) => console.error('Database connection lost:', e.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    script: (sql) => pool.query(sql),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const out = await fn({ query: async (s, p) => (await c.query(s, p)).rows, script: (s) => c.query(s) });
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir) {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dir) await mkdir(dir, { recursive: true });
  const lite = await PGlite.create(dir || undefined);
  const wrap = (c) => ({ query: async (s, p) => (await c.query(s, p)).rows, script: (s) => c.exec(s) });
  return { ...wrap(lite), tx: (fn) => lite.transaction((t) => fn(wrap(t))), close: () => lite.close() };
}

async function migrate(db) {
  await db.script('create table if not exists migrations (name text primary key)');
  const dir = path.join(APP_DIR, 'server/migrations');
  for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = await readFile(path.join(dir, name), 'utf8');
    await db.tx(async (q) => {
      await q.query('lock table migrations');
      if ((await q.query('select 1 from migrations where name=$1', [name])).length) return;
      await q.script(sql);
      await q.query('insert into migrations values ($1)', [name]);
    });
  }
}
