// The try-out version: the same accounts, records and rules as the server, running inside one phone or browser.
// Everything stays on that device, so two phones do not see each other. It is for made-up data only.
import { PGlite } from '@electric-sql/pglite';
import migration from '../server/migrations/001_init.sql';
import { makeKeyring, randomKey, sha } from '../server/crypto.js';
import { makeSms } from '../server/sms.js';
import { prepare } from '../server/seed.js';
import { UserError, fail } from '../server/util.js';
import * as A from '../server/accounts.js';
import * as R from '../server/records.js';
import { ACTIONS } from '../server/actions.js';

const KEY = 'staneal_try_key', SESSION = 'staneal_try_session', DB = 'staneal-try-1';
const wrap = (c) => ({ query: async (s, p) => (await c.query(s, p)).rows, script: (s) => c.exec(s) });

/** Only one tab may use the saved data at a time. */
function onlyTab() {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((ok, no) => {
    navigator.locks.request(DB, { ifAvailable: true }, (lock) => {
      if (!lock) { no(new UserError('Staneal is already open in another tab. Please close that one first.')); return; }
      ok();
      return new Promise(() => {});
    });
  });
}

async function open() {
  await onlyTab();
  const load = async (name) => { const r = await fetch(new URL(name, document.baseURI)); if (!r.ok) throw new Error('Missing ' + name); return r; };
  const [pg, initdb, bundle] = await Promise.all([
    load('db/pglite.wasm').then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b)),
    load('db/initdb.wasm').then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b)),
    load('db/pglite.data').then((r) => r.blob()),
  ]);
  const lite = await PGlite.create('idb://' + DB, { pgliteWasmModule: pg, initdbWasmModule: initdb, fsBundle: bundle });
  const db = { ...wrap(lite), tx: (fn) => lite.transaction((t) => fn(wrap(t))) };
  if (!(await db.query(`select to_regclass('public.accounts') is not null as ready`))[0].ready) await db.tx((q) => q.script(migration));
  let key = localStorage.getItem(KEY);
  if (!key) localStorage.setItem(KEY, key = randomKey());
  const config = { testMode: true, tryOut: true };
  const ctx = { config, keys: makeKeyring(key), sms: makeSms(config), db };
  await prepare(ctx);
  return ctx;
}

const routes = ACTIONS.map(([url, roles, fn]) => ({ roles, fn, names: [...url.matchAll(/:(\w+)/g)].map((m) => m[1]), match: new RegExp('^' + url.replace(/:\w+/g, '([^/]+)') + '$') }));
const signIn = ({ session, account, created }) => { localStorage.setItem(SESSION, session.token); return { id: account.id, created }; };

async function me(ctx) {
  const a = await A.sessionAccount(ctx.db, localStorage.getItem(SESSION));
  if (!a) fail('Please sign in again.', 401);
  if (a.role !== 'admin' && !(await A.getSettings(ctx.db)).open[a.role]) fail('This portal is temporarily closed by the administrator.', 401);
  return a;
}
async function handle(ctx, method, path, body) {
  if (method === 'GET') {
    if (path === 'public') {
      const s = await A.getSettings(ctx.db);
      return { announce: s.announce, selfReg: s.selfReg, testMode: true, tryOut: true, signedIn: Boolean(await A.sessionAccount(ctx.db, localStorage.getItem(SESSION))) };
    }
    const who = await me(ctx), [kind, id] = path.split('/');
    if (path === 'state') return R.stateFor(ctx, who);
    if (kind === 'records') return R.openRecord(ctx, who, id);
    if (kind === 'files') return R.openFile(ctx, who, id);
    fail('Not found.', 404);
  }
  if (path === 'otp/send') return A.sendOtp(ctx, body.phone);
  if (path === 'otp/verify') return signIn(await A.verifyOtp(ctx, body));
  if (path === 'login') return signIn(await A.login(ctx, body));
  if (path === 'activate') return A.activate(ctx, body);
  if (path === 'logout') {
    await ctx.db.query('delete from sessions where token_hash=$1', [sha(localStorage.getItem(SESSION) || '')]);
    localStorage.removeItem(SESSION);
    return {};
  }
  for (const r of routes) {
    const m = r.match.exec(path);
    if (!m) continue;
    const who = await me(ctx);
    if (!r.roles.includes(who.role)) fail('You cannot do this.', 403);
    const { notify, ...out } = (await r.fn(ctx, who, body, Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])])))) || {};
    return out;
  }
  return fail('Not found.', 404);
}

let opening = null;
window.StanealLocal = {
  /** Answers like the server does: { status, body }. */
  async request(method, path, body) {
    try {
      const ctx = await (opening ||= open());
      return { status: 200, body: await handle(ctx, method, path, body || {}) };
    } catch (e) {
      if (e instanceof UserError) return { status: e.status, body: { error: e.message } };
      console.error(method, path.split('/')[0], e.message);
      return { status: 500, body: { error: 'Something went wrong. Please try again.' } };
    }
  },
  /** Clears all try-out data on this device. */
  async reset() {
    const ctx = await opening;
    await ctx.db.script('drop schema public cascade; create schema public');
    localStorage.removeItem(SESSION); localStorage.removeItem(KEY);
    location.reload();
  },
};
