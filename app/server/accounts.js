import { randomInt } from 'node:crypto';
import { checkPass, hashPass, newInviteCode, newOtp, same, sha, token } from './crypto.js';
import { fail, oneOf, phoneDigits, text } from './util.js';
import { createRecord } from './records.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const PREFIX = { clinic: 'CLN', pharmacy: 'PHR', scan: 'SCN' };
export const PARTNER_ROLES = Object.keys(PREFIX);

export async function log(q, actor, message, patientId = null) {
  await q.query('insert into activity (ts, actor, text, patient_id) values ($1,$2,$3,$4)', [Date.now(), actor, message, patientId]);
}
export async function getSettings(q) {
  return Object.fromEntries((await q.query('select k, v from settings')).map((r) => [r.k, r.v]));
}

/* ---------- sessions ---------- */
export async function startSession(q, account) {
  const t = token(), now = Date.now();
  const ttl = account.role === 'patient' ? 30 * DAY : 12 * HOUR;
  await q.query('delete from sessions where expires < $1', [now]);
  await q.query('insert into sessions values ($1,$2,$3,$4)', [sha(t), account.id, now, now + ttl]);
  return { token: t, maxAge: ttl / 1000 };
}
export async function sessionAccount(q, t) {
  if (!t) return null;
  const [a] = await q.query(
    `select a.id, a.role, a.name, a.area, a.data_key from sessions s join accounts a on a.id = s.account_id
     where s.token_hash = $1 and s.expires > $2 and a.status = 'active'`, [sha(t), Date.now()]);
  return a || null;
}
async function assertOpen(q, role) {
  if (role !== 'admin' && !(await getSettings(q)).open[role]) fail('This portal is temporarily closed by the administrator.', 403);
}

/* ---------- patients: phone and one-time code ---------- */
/** The made-up patients in test mode. Many testers share them, so they get more codes. */
const SAMPLE_PHONES = /^900000000[1-4]$/;
export async function sendOtp(ctx, phoneRaw) {
  const phone = phoneDigits(phoneRaw) || fail('Please enter a 10 digit mobile number.');
  const ph = ctx.keys.phoneHash(phone), now = Date.now(), code = newOtp();
  const recent = await ctx.db.query('select created from otps where phone_hash=$1 and created > $2', [ph, now - 15 * MIN]);
  if (recent.length >= (ctx.config?.tryOut || (ctx.config?.testMode && SAMPLE_PHONES.test(phone)) ? 500 : 5)) fail('Too many codes were sent to this number. Please wait 15 minutes.', 429);
  await ctx.db.query('delete from otps where created < $1', [now - DAY]);
  await ctx.db.query('insert into otps (phone_hash, code_hash, created, expires) values ($1,$2,$3,$4)', [ph, ctx.keys.otpHash(ph, code), now, now + 5 * MIN]);
  // Whether the number has an account is only told after the code proves they own it.
  return ctx.sms.sendOtp(phone, code);
}

async function useOtp(ctx, phone, code) {
  const ph = ctx.keys.phoneHash(phone);
  // Counted in its own statement, so a wrong try stays counted.
  const [o] = await ctx.db.query(
    `update otps set attempts = attempts + 1 where id = (select id from otps where phone_hash=$1 order by id desc limit 1)
     returning id, code_hash, attempts, used, expires`, [ph]);
  if (!o || o.used || o.expires < Date.now()) fail('This code has expired. Please ask for a new one.');
  if (o.attempts > 5) fail('Too many wrong tries. Please ask for a new code.', 429);
  if (!same(o.code_hash, ctx.keys.otpHash(ph, String(code ?? '').trim()))) fail('That code is not right. Check the SMS and try again.');
  const claimed = await ctx.db.query('update otps set used = true where id=$1 and not used returning id', [o.id]);
  if (!claimed.length) fail('This code has expired. Please ask for a new one.');
  return ph;
}

export async function verifyOtp(ctx, { phone: phoneRaw, code, name: nameRaw }) {
  const phone = phoneDigits(phoneRaw) || fail('Please enter a 10 digit mobile number.');
  const registering = nameRaw !== undefined;
  const name = registering ? text(nameRaw, 'Your name', { max: 80, required: true }) : null;
  await assertOpen(ctx.db, 'patient');
  if (registering && !(await getSettings(ctx.db)).selfReg) fail('Patient registration is closed by the administrator.', 403);
  const ph = await useOtp(ctx, phone, code);
  return ctx.db.tx(async (q) => {
    let [a] = await q.query('select id, role, status from accounts where phone_hash=$1', [ph]);
    let created = false;
    if (!a) {
      if (!registering) fail('No patient account uses this number yet. Please create a new account.', 404);
      a = await createPatient(ctx, q, { phone, name });
      created = true;
    }
    if (a.status !== 'active') fail('This account is suspended. Please contact the administrator.', 403);
    await log(q, a.id, created ? 'Patient ID created' : 'Signed in with OTP', a.id);
    return { account: a, created, session: await startSession(q, a) };
  });
}

export async function createPatient(ctx, q, { phone, name, id }) {
  // Random numbers, so an ID says nothing about how many patients there are and is hard to guess.
  while (!id) {
    const tryId = 'PAT-' + randomInt(100000, 1000000);
    if (!(await q.query('select 1 from accounts where id=$1', [tryId])).length) id = tryId;
  }
  await q.query(`insert into accounts (id, role, status, phone_hash, data_key, created) values ($1,'patient','active',$2,$3,$4)`,
    [id, ctx.keys.phoneHash(phone), ctx.keys.newDataKey(id), Date.now()]);
  await createRecord(ctx, q, { kind: 'profile', patientId: id, data: { name, phone } });
  return { id, role: 'patient', status: 'active' };
}

export async function findPatient(ctx, q, raw) {
  const s = String(raw ?? '').trim().toUpperCase();
  const phone = phoneDigits(s);
  const [a] = phone
    ? await q.query(`select id from accounts where phone_hash=$1 and role='patient' and status='active'`, [ctx.keys.phoneHash(phone)])
    : await q.query(`select id from accounts where id=$1 and role='patient' and status='active'`, [s]);
  return a ? a.id : null;
}

/* ---------- partners and admin: ID and passcode ---------- */
export async function login(ctx, { role, id, pass }) {
  const bad = 'ID or passcode is incorrect.';
  const key = String(id ?? '').trim().toUpperCase();
  const [a] = await ctx.db.query(`select * from accounts where id=$1 and role=$2 and role <> 'patient'`, [key, String(role)]);
  if (a && a.locked_until > Date.now()) fail('Too many wrong tries. Please wait 15 minutes.', 429);
  const ok = await checkPass(String(pass ?? '').slice(0, 200), a?.pass_hash);
  if (!ok) {
    if (a) await ctx.db.query(
      `update accounts set locked_until = case when failed + 1 >= 5 then $2 else locked_until end,
       failed = case when failed + 1 >= 5 then 0 else failed + 1 end where id=$1`, [a.id, Date.now() + 15 * MIN]);
    fail(bad, 401);
  }
  if (a.status !== 'active') fail(a.status === 'suspended' ? 'This account is suspended. Please contact the administrator.' : bad, 403);
  await assertOpen(ctx.db, a.role);
  return ctx.db.tx(async (q) => {
    await q.query('update accounts set failed=0, locked_until=0 where id=$1', [a.id]);
    await log(q, a.id, 'Signed in');
    return { account: a, session: await startSession(q, a) };
  });
}

export async function activate(ctx, { id, code, pass }) {
  if (typeof pass !== 'string' || pass.length < 8 || pass.length > 200) fail('Passcode must have at least 8 characters.');
  const key = String(id ?? '').trim().toUpperCase();
  const given = sha(String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const passHash = await hashPass(pass);
  const [a] = await ctx.db.query(
    `update accounts set status='active', pass_hash=$3, invite_hash=null, invite_expires=null, failed=0, locked_until=0
     where id=$1 and invite_hash=$2 and invite_expires > $4 and status <> 'suspended' returning id, name`, [key, given, passHash, Date.now()]);
  if (!a) fail('This ID and invite code do not match, or the code has expired. Ask the administrator for a new one.');
  await ctx.db.query('delete from sessions where account_id=$1', [a.id]);
  await log(ctx.db, a.id, 'Account activated');
  return { name: a.name };
}

/* ---------- administrator ---------- */
export async function addPartner(ctx, admin, body) {
  const role = oneOf(body.role, PARTNER_ROLES, 'Type');
  const name = text(body.name, 'Name', { max: 100, required: true }), area = text(body.area, 'Area', { max: 100, required: true });
  return ctx.db.tx(async (q) => {
    await q.query('lock table accounts in share row exclusive mode'); // two adds at once must not pick the same number
    const [{ n }] = await q.query(`select coalesce(max(substring(id from 5)::int), 0) + 1 as n from accounts where role=$1`, [role]);
    const id = `${PREFIX[role]}-${String(n).padStart(3, '0')}`;
    await q.query(`insert into accounts (id, role, status, name, area, created) values ($1,$2,'invited',$3,$4,$5)`, [id, role, name, area, Date.now()]);
    const code = await setInvite(q, id);
    await log(q, admin.id, `Partner invited (${id})`);
    return { id, code };
  });
}
async function setInvite(q, id) {
  const code = newInviteCode();
  await q.query('update accounts set invite_hash=$2, invite_expires=$3 where id=$1', [id, sha(code), Date.now() + 7 * DAY]);
  return code;
}
const partner = async (q, id) => (await q.query('select id, status from accounts where id=$1 and role = any($2)', [String(id), PARTNER_ROLES]))[0] || fail('Partner not found.', 404);

export async function reinvite(ctx, admin, id) {
  return ctx.db.tx(async (q) => {
    const p = await partner(q, id);
    if (p.status === 'suspended') fail('Reinstate this partner first.');
    const code = await setInvite(q, p.id);
    await log(q, admin.id, `New invite code made (${p.id})`);
    return { id: p.id, code };
  });
}
export async function editPartner(ctx, admin, id, body) {
  const name = text(body.name, 'Name', { max: 100, required: true }), area = text(body.area, 'Area', { max: 100, required: true });
  const p = await partner(ctx.db, id);
  await ctx.db.query('update accounts set name=$2, area=$3 where id=$1', [p.id, name, area]);
  await log(ctx.db, admin.id, `Partner details edited (${p.id})`);
}
export async function setPartnerStatus(ctx, admin, id, status) {
  oneOf(status, ['active', 'suspended'], 'Status');
  await ctx.db.tx(async (q) => {
    const p = await partner(q, id);
    if (p.status === 'invited') fail('This partner has not activated the account yet.');
    await q.query('update accounts set status=$2 where id=$1', [p.id, status]);
    if (status === 'suspended') await q.query('delete from sessions where account_id=$1', [p.id]);
    await log(q, admin.id, `Partner ${p.id} set to ${status}`);
  });
}
export async function saveSetting(ctx, admin, { key, value }) {
  let k = key, v = value;
  if (k === 'announce') v = text(v, 'Announcement', { max: 500 });
  else if (k === 'selfReg') v = Boolean(v);
  else if (k === 'avgMin') { if (!Number.isInteger(v) || v < 2 || v > 60) fail('Enter a number from 2 to 60.'); }
  else if (k?.startsWith?.('open.')) {
    const portal = oneOf(k.slice(5), ['patient', ...PARTNER_ROLES], 'Portal');
    await ctx.db.query(`update settings set v = jsonb_set(v, array[$1::text], $2::text::jsonb) where k='open'`, [portal, JSON.stringify(Boolean(v))]);
    await log(ctx.db, admin.id, 'Portal setting changed');
    return;
  } else fail('Unknown setting.');
  await ctx.db.query('update settings set v=$2::text::jsonb where k=$1', [k, JSON.stringify(v)]);
  await log(ctx.db, admin.id, k === 'announce' ? 'Announcement updated' : k === 'avgMin' ? 'Queue estimate changed' : 'Registration setting changed');
}
