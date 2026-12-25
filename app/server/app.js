import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import path from 'node:path';
import { APP_DIR } from './config.js';
import { sha } from './crypto.js';
import { UserError, fail, limiter } from './util.js';
import * as A from './accounts.js';
import * as R from './records.js';

const COOKIE = 'mh_session';

export async function buildApp(ctx) {
  const { config, db } = ctx;
  const app = Fastify({ logger: config.production ? { redact: ['req.headers.cookie'] } : false, trustProxy: config.trustProxy, bodyLimit: 256 * 1024 });
  // JSON only: a form on another site cannot send JSON, which together with the strict cookie stops forged requests.
  app.removeContentTypeParser('text/plain');
  await app.register(fastifyCookie);
  await app.register(fastifyStatic, { root: path.join(APP_DIR, 'public'), cacheControl: false });

  app.addHook('onSend', async (req, reply) => {
    reply.headers({
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
      ...(config.production && { 'Strict-Transport-Security': 'max-age=31536000' }),
    });
    reply.header('Cache-Control', req.url.startsWith('/api/') ? 'no-store' : 'no-cache');
  });
  app.setErrorHandler((e, req, reply) => {
    if (e instanceof UserError) return reply.code(e.status).send({ error: e.message });
    if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.code(413).send({ error: 'That is too large to send.' });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: 'That request is not valid.' });
    console.error(req.method, req.routeOptions?.url, e.code || '', e.message); // never the body: it can hold medical text
    return reply.code(500).send({ error: 'Something went wrong. Please try again.' });
  });

  /* ---------- live updates ---------- */
  const streams = new Map();
  async function notify(ids) {
    const all = [...new Set(ids.filter(Boolean))];
    for (const id of new Set([...all, ...(await R.caregiversOf(db, all))])) for (const s of streams.get(id) || []) s.write('data: changed\n\n');
  }
  const notifyAll = () => { for (const set of streams.values()) for (const s of set) s.write('data: changed\n\n'); };
  const beat = setInterval(() => { for (const set of streams.values()) for (const s of set) s.write(': hi\n\n'); }, 25000);
  app.addHook('preClose', async () => { clearInterval(beat); for (const set of streams.values()) for (const s of set) s.end(); });

  /* ---------- who is asking ---------- */
  const auth = (...roles) => async (req) => {
    const me = await A.sessionAccount(db, req.cookies[COOKIE]);
    if (!me) fail('Please sign in again.', 401);
    if (roles.length && !roles.includes(me.role)) fail('You cannot do this.', 403);
    if (me.role !== 'admin' && !(await A.getSettings(db)).open[me.role]) fail('This portal is temporarily closed by the administrator.', 401);
    req.me = me;
  };
  const cookie = { path: '/', httpOnly: true, sameSite: 'strict', secure: config.production };
  const signIn = (reply, s) => reply.setCookie(COOKIE, s.token, { ...cookie, maxAge: s.maxAge });
  const ipLimit = limiter(config.authLimit ?? 60, 15 * 60000);
  const guard = async (req) => ipLimit(req.ip);

  /** A signed-in action: runs, tells everyone affected, answers with the result. */
  const action = (url, roles, fn, opts = {}) => app.post('/api/' + url, { preHandler: auth(...roles), ...opts }, async (req) => {
    const { notify: who, ...out } = (await fn(req.me, req.body || {}, req.params)) || {};
    if (who) await notify(who);
    return out;
  });

  app.get('/healthz', async () => { await db.query('select 1'); return { ok: true }; });
  app.get('/api/public', async (req) => {
    const s = await A.getSettings(db);
    return { announce: s.announce, selfReg: s.selfReg, testMode: config.testMode, signedIn: Boolean(await A.sessionAccount(db, req.cookies[COOKIE])) };
  });
  app.post('/api/otp/send', { preHandler: guard }, (req) => A.sendOtp(ctx, req.body?.phone));
  app.post('/api/otp/verify', { preHandler: guard }, async (req, reply) => {
    const r = await A.verifyOtp(ctx, req.body || {});
    signIn(reply, r.session);
    return { id: r.account.id, created: r.created };
  });
  app.post('/api/login', { preHandler: guard }, async (req, reply) => {
    const r = await A.login(ctx, req.body || {});
    signIn(reply, r.session);
    return { id: r.account.id };
  });
  app.post('/api/activate', { preHandler: guard }, (req) => A.activate(ctx, req.body || {}));
  app.post('/api/logout', async (req, reply) => {
    if (req.cookies[COOKIE]) await db.query('delete from sessions where token_hash=$1', [sha(req.cookies[COOKIE])]);
    reply.clearCookie(COOKIE, cookie);
    return {};
  });

  app.get('/api/state', { preHandler: auth() }, (req) => R.stateFor(ctx, req.me));
  app.get('/api/events', { preHandler: auth() }, (req, reply) => {
    reply.hijack();
    const s = reply.raw, id = req.me.id;
    s.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    s.write(': hi\n\n');
    if (!streams.has(id)) streams.set(id, new Set());
    streams.get(id).add(s);
    s.on('close', () => { const set = streams.get(id); set.delete(s); if (!set.size) streams.delete(id); });
  });
  app.get('/api/records/:rid', { preHandler: auth() }, (req) => R.openRecord(ctx, req.me, req.params.rid));
  app.get('/api/files/:id', { preHandler: auth() }, async (req, reply) => {
    const f = await R.openFile(ctx, req.me, req.params.id);
    return reply.type(f.mime).header('Content-Disposition', 'inline; filename="report"').send(f.body);
  });

  action('appointments', ['patient'], (me, b) => R.book(ctx, me, b));
  action('appointments/:rid/cancel', ['patient'], (me, b, p) => R.cancelAppointment(ctx, me, p.rid));
  action('appointments/:rid/state', ['clinic'], (me, b, p) => R.setQueueState(ctx, me, p.rid, b.state));
  action('visits', ['clinic'], (me, b) => R.saveVisit(ctx, me, b));
  action('send', ['patient'], (me, b) => R.sendTo(ctx, me, b));
  action('scan', ['pharmacy', 'scan'], (me, b) => R.scan(ctx, me, b.code));
  action('dispense', ['pharmacy'], (me, b) => R.dispense(ctx, me, b));
  action('orders/:rid/state', ['pharmacy'], (me, b, p) => R.setOrderState(ctx, me, p.rid, b.state));
  action('tests/accept', ['scan'], (me, b) => R.acceptTest(ctx, me, b));
  action('reports', ['scan'], (me, b) => R.uploadReport(ctx, me, b), { bodyLimit: 8 * 1024 * 1024 });
  action('lookup', ['clinic', 'pharmacy', 'scan'], (me, b) => R.lookup(ctx, me, b.q));
  action('requests', ['clinic', 'pharmacy', 'scan'], (me, b) => R.askAccess(ctx, me, b.pid));
  action('requests/:id/approve', ['patient'], (me, b, p) => R.answerRequest(ctx, me, p.id, true));
  action('requests/:id/decline', ['patient'], (me, b, p) => R.answerRequest(ctx, me, p.id, false));
  action('caregivers', ['patient'], (me, b) => R.addCaregiver(ctx, me, b));
  action('caregivers/:id/remove', ['patient'], (me, b, p) => R.removeCaregiver(ctx, me, p.id));
  action('emergency-summary', ['patient'], (me, b) => R.saveEmergency(ctx, me, b));
  action('emergency', ['clinic'], (me, b) => R.openEmergency(ctx, me, b));
  action('alerts/:id/ack', ['patient'], (me, b, p) => R.ackAlert(ctx, me, p.id));
  action('reminders/:rid/confirm', ['patient'], (me, b, p) => R.confirmReminder(ctx, me, p.rid));

  const admin = (url, fn) => action('admin/' + url, ['admin'], async (me, b, p) => { const r = await fn(me, b, p); notifyAll(); return r; });
  admin('partners', (me, b) => A.addPartner(ctx, me, b));
  admin('partners/:id', (me, b, p) => A.editPartner(ctx, me, p.id, b));
  admin('partners/:id/invite', (me, b, p) => A.reinvite(ctx, me, p.id));
  admin('partners/:id/status', (me, b, p) => A.setPartnerStatus(ctx, me, p.id, b.status));
  admin('settings', (me, b) => A.saveSetting(ctx, me, b));
  return app;
}
