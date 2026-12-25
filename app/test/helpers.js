import { randomBytes } from 'node:crypto';
import { openDb } from '../server/db.js';
import { makeKeyring } from '../server/crypto.js';
import { makeSms } from '../server/sms.js';
import { prepare } from '../server/seed.js';
import { buildApp } from '../server/app.js';

/** A fresh app with sample data. Uses TEST_DATABASE_URL (emptied first) when given, else an in-memory database. */
export async function startApp() {
  const databaseUrl = process.env.TEST_DATABASE_URL || null;
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const c = new pg.Client(databaseUrl);
    await c.connect();
    await c.query('drop schema public cascade; create schema public');
    await c.end();
  }
  const config = { testMode: true, production: false, authLimit: 1000 };
  const ctx = { config, keys: makeKeyring(randomBytes(32).toString('base64')), sms: makeSms(config), db: await openDb({ databaseUrl, pgliteDir: null }) };
  await prepare(ctx);
  const app = await buildApp(ctx);

  function client(cookie = '') {
    const call = async (method, url, body) => {
      const r = await app.inject({ method, url: '/api/' + url, headers: { cookie }, ...(body && { payload: body }) });
      const set = r.cookies.find((c) => c.name === 'mh_session');
      if (set) cookie = `mh_session=${set.value}`;
      const type = String(r.headers['content-type']);
      return { status: r.statusCode, headers: r.headers, body: type.includes('json') ? r.json() : r.rawPayload };
    };
    const c = {
      get: (url) => call('GET', url),
      post: (url, body = {}) => call('POST', url, body),
      /** Posts and insists it worked. */
      async ok(url, body) { const r = await c.post(url, body); if (r.status !== 200) throw new Error(`${url}: ${r.status} ${r.body.error}`); return r.body; },
      state: async () => (await call('GET', 'state')).body,
    };
    return c;
  }
  const patient = async (phone, name) => {
    const c = client(), { testCode } = await c.ok('otp/send', { phone });
    c.id = (await c.ok('otp/verify', { phone, code: testCode, ...(name && { name }) })).id;
    return c;
  };
  const partner = async (id, role, pass = 'demo1234') => { const c = client(); await c.ok('login', { id, role, pass }); return c; };
  return { app, ctx, client, patient, partner, admin: () => partner('ADMIN-01', 'admin', 'admin1234'), stop: async () => { await app.close(); await ctx.db.close(); } };
}
