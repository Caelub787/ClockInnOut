import pg from 'pg';
import { readFile } from 'node:fs/promises';

// Keep dates as plain YYYY-MM-DD text so they never shift between time zones
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
pg.types.setTypeParser(pg.types.builtins.TIME, (v) => v.slice(0, 5));

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 20_000,
});
// Neon closes idle connections when it sleeps. Without this the whole app would crash.
pool.on('error', (err) => console.error('Idle database connection closed:', err.message));

export async function migrate() {
  await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
}

export const rows = async (db, text, params) => (await db.query(text, params)).rows;
export const row = async (db, text, params) => (await db.query(text, params)).rows[0];

export async function tx(fn) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch((e) => { broken = e; });
    throw err;
  } finally {
    client.release(broken);
  }
}
