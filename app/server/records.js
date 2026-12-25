import { decrypt, encrypt, newId, same } from './crypto.js';
import { SLOTS, dateFromToday, fail, isoDate, limiter, oneOf, text } from './util.js';
import { findPatient, getSettings, log } from './accounts.js';

export const HISTORY = ['visit', 'rx', 'scanreq', 'scanacc', 'scanrep', 'dispensed'];
const RELATIONS = ['Son', 'Daughter', 'Husband', 'Wife', 'Father', 'Mother', 'Brother', 'Sister', 'Other family member'];
const EMERGENCY_REASONS = ['Patient is unconscious', 'Patient cannot speak or understand', 'No phone and no family present'];
export const FILE_TYPES = { 'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-', 'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8, 'image/png': (b) => b.subarray(1, 4).toString('latin1') === 'PNG' };
const MAX_FILE = 5 * 1024 * 1024;

/* ---------- storage ---------- */
async function patientKey(ctx, q, patientId) {
  const [a] = await q.query('select data_key from accounts where id=$1', [patientId]);
  return ctx.keys.dataKey(patientId, a.data_key);
}
/** Every record is encrypted with its patient's own key. `share` lists the partners who may open it. */
export async function createRecord(ctx, q, { kind, patientId, clinicId = null, ref = null, visit = null, data, share = [], meta = {}, ts = Date.now() }) {
  const rid = newId('R-');
  const blob = encrypt(await patientKey(ctx, q, patientId), JSON.stringify(data), rid);
  await q.query('insert into records values ($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,$9)', [rid, ts, kind, patientId, clinicId, ref, visit, JSON.stringify(meta), blob]);
  for (const id of new Set(share)) await grant(q, rid, id);
  return rid;
}
export async function grant(q, rid, accountId) {
  return (await q.query('insert into access values ($1,$2) on conflict do nothing returning rid', [rid, accountId])).length;
}
const setMeta = (q, rid, patch) => q.query('update records set meta = meta || $2::text::jsonb where rid=$1', [rid, JSON.stringify(patch)]);

export function decode(ctx, row, dataKeys) {
  let key = dataKeys.get(row.patient_id);
  if (!key) dataKeys.set(row.patient_id, key = ctx.keys.dataKey(row.patient_id, row.data_key));
  return {
    ...JSON.parse(decrypt(key, row.data, row.rid)),
    rid: row.rid, ts: row.ts, kind: row.kind, patientId: row.patient_id,
    ...(row.clinic_id && { clinicId: row.clinic_id }), ...(row.ref && { ref: row.ref }), ...(row.visit && { visit: row.visit }),
  };
}
const FULL = 'select r.*, a.data_key from records r join accounts a on a.id = r.patient_id';
const open1 = (ctx, row) => decode(ctx, row, new Map());

async function patientName(ctx, q, patientId) {
  const [row] = await q.query(`${FULL} where r.patient_id=$1 and r.kind='profile' limit 1`, [patientId]);
  return open1(ctx, row).name;
}
const caresFor = async (q, caregiverId, patientId) => (await q.query('select 1 from caregivers where patient_id=$1 and caregiver_id=$2', [patientId, caregiverId])).length > 0;

/** The one rule for who may open a record. The administrator never passes it. */
export async function canOpen(q, account, row) {
  if (account.role === 'admin') return false;
  if (account.role === 'patient') return row.patient_id === account.id || caresFor(q, account.id, row.patient_id);
  return (await q.query('select 1 from access where rid=$1 and account_id=$2', [row.rid, account.id])).length > 0;
}
export const qrCode = (ctx, rid) => `HN1|${rid}|${ctx.keys.qrToken(rid)}`;

/** Loads and locks a record the account may act on, by access or by the QR code it scanned. */
async function lockRecord(ctx, q, account, rid, kind, code) {
  const [row] = await q.query(`${FULL} where r.rid=$1 for update of r`, [String(rid)]);
  if (!row || row.kind !== kind) fail('Record not found.', 404);
  const viaCode = typeof code === 'string' && same(code, qrCode(ctx, row.rid));
  if (!viaCode && !(await canOpen(q, account, row))) fail('Record not found.', 404);
  return row;
}

/* ---------- what one account sees ---------- */
export async function stateFor(ctx, me) {
  const q = ctx.db, settings = await getSettings(q);
  const accounts = await q.query(`select id, role, name, area, status from accounts where role in ('clinic','pharmacy','scan') order by id`);
  const out = { me: { id: me.id, role: me.role, name: me.name }, settings, accounts, records: [], mine: [], requests: [], alerts: [], testMode: ctx.config.testMode };
  if (me.role === 'admin') return Object.assign(out, await adminView(q));

  const patient = me.role === 'patient';
  let family = [];
  if (patient) {
    const links = await q.query('select * from caregivers where patient_id=$1 or caregiver_id=$1', [me.id]);
    family = links.filter((l) => l.caregiver_id === me.id).map((l) => l.patient_id);
    const names = new Map();
    for (const l of links.filter((x) => x.patient_id === me.id)) names.set(l.caregiver_id, await patientName(ctx, q, l.caregiver_id));
    out.caregivers = links.filter((l) => l.patient_id === me.id).map((l) => ({ id: l.caregiver_id, rel: l.rel, name: names.get(l.caregiver_id) }));
    out.caredFor = links.filter((l) => l.caregiver_id === me.id).map((l) => ({ id: l.patient_id, rel: l.rel }));
  }
  const cols = `select r.*, a.data_key, ap.date as ap_date, ap.token, ap.state,
    (select count(*)::int from appointments x where x.clinic_id=ap.clinic_id and x.date=ap.date and x.state='waiting' and x.token<ap.token) as ahead,
    exists(select 1 from appointments x where x.clinic_id=ap.clinic_id and x.date=ap.date and x.state='in') as in_room,
    (select json_agg(json_build_object('id', f.id, 'mime', f.mime)) from files f where f.rid=r.rid) as files
    from records r join accounts a on a.id=r.patient_id left join appointments ap on ap.rid=r.rid`;
  const people = [me.id, ...family];
  const rows = patient
    ? await q.query(`${cols} where r.patient_id = any($1) order by r.ts desc limit 3000`, [people])
    : await q.query(`${cols} join access ac on ac.rid=r.rid and ac.account_id=$1 order by r.ts desc limit 3000`, [me.id]);
  const shared = new Map();
  if (patient) for (const s of await q.query('select ac.* from access ac join records r on r.rid=ac.rid where r.patient_id=$1', [me.id])) shared.set(s.rid, [...(shared.get(s.rid) || []), s.account_id]);

  const dataKeys = new Map();
  for (const row of rows) {
    const p = decode(ctx, row, dataKeys);
    if (row.files) p.files = row.files;
    if (patient && row.patient_id === me.id && (row.kind === 'rx' || row.kind === 'scanreq')) p.code = qrCode(ctx, row.rid);
    out.mine.push(p);
    out.records.push(publicMeta(row, p, shared.get(row.rid)));
  }
  out.requests = patient
    ? await q.query('select * from requests where patient_id = any($1) order by ts desc limit 200', [people])
    : await q.query('select * from requests where from_id=$1 order by ts desc limit 200', [me.id]);
  out.requests = out.requests.map((r) => ({ id: r.id, ts: r.ts, from: r.from_id, patientId: r.patient_id, scope: r.scope, status: r.status, done: r.done, n: r.n }));
  if (patient) out.alerts = (await q.query(
    `select * from alerts al where patient_id = any($1) and not exists (select 1 from alert_acks k where k.alert_id=al.id and k.account_id=$2) order by ts desc`, [people, me.id]))
    .map((a) => ({ id: a.id, ts: a.ts, patientId: a.patient_id, from: a.from_id, reason: a.reason }));
  return out;
}
function publicMeta(row, p, shared) {
  const { given, ...meta } = row.meta;
  return {
    rid: row.rid, ts: row.ts, ...meta,
    ...(given && p.items && { given: given.map((i) => p.items[i].name) }),
    ...(shared && { sharedWith: shared }),
    ...(row.state && { appt: { clinicId: row.clinic_id, date: row.ap_date, token: row.token, state: row.state, ahead: row.ahead, inRoom: row.in_room } }),
  };
}
async function adminView(q) {
  const [stats] = await q.query(
    `select (select count(*)::int from accounts where role='patient') as patients, (select count(*)::int from records) as records,
     (select count(*)::int from appointments where date=$1 and state <> 'cancelled') as bookings,
     (select coalesce(sum(length(data)),0)::float8 from records) + (select coalesce(sum(length(data)),0)::float8 from files) as bytes`, [isoDate()]);
  const sealed = (await q.query('select rid, ts, data from records order by ts desc limit 10')).map((r) => ({ rid: r.rid, ts: r.ts, ct: Buffer.from(r.data).toString('base64').slice(0, 44) }));
  const activity = (await q.query('select ts, actor, text from activity order by id desc limit 80')).map((l) => ({ ...l, actor: l.actor.startsWith('PAT-') ? 'A patient' : l.actor }));
  return { stats, sealed, log: activity };
}
export async function openRecord(ctx, me, rid) {
  const [row] = await ctx.db.query(`${FULL} where r.rid=$1`, [String(rid)]);
  if (me.role === 'admin') fail('Could not open. The administrator has no access to patient records.', 403);
  if (!row || !(await canOpen(ctx.db, me, row))) fail('Record not found.', 404);
  return open1(ctx, row);
}
export async function openFile(ctx, me, id) {
  const [f] = await ctx.db.query('select f.id, f.mime, f.data as body, r.rid, r.patient_id, a.data_key from files f join records r on r.rid=f.rid join accounts a on a.id=r.patient_id where f.id=$1', [String(id)]);
  if (!f || !(await canOpen(ctx.db, me, f))) fail('File not found.', 404);
  return { mime: f.mime, body: decrypt(ctx.keys.dataKey(f.patient_id, f.data_key), f.body, f.id) };
}

/* ---------- appointments ---------- */
export async function book(ctx, me, b) {
  const date = dateFromToday(b.date, 'The date', 180), slot = oneOf(b.slot, SLOTS, 'Time'), reason = text(b.reason, 'Reason', { max: 300 });
  return ctx.db.tx(async (q) => {
    const [c] = await q.query(`select id from accounts where id=$1 and role='clinic' and status='active'`, [String(b.clinic)]);
    if (!c) fail('This clinic is not open for booking.');
    // The counter row is locked until commit, so two patients can never get the same token.
    const [{ last_token: token }] = await q.query(
      `insert into queue_days values ($1,$2,1) on conflict (clinic_id, date) do update set last_token = queue_days.last_token + 1 returning last_token`, [c.id, date]);
    if ((await q.query(`select 1 from appointments where clinic_id=$1 and patient_id=$2 and date=$3 and state in ('waiting','in')`, [c.id, me.id, date])).length) fail('You already have a booking at this clinic on that day.');
    const rid = await createRecord(ctx, q, { kind: 'appt', patientId: me.id, clinicId: c.id, share: [c.id], data: { patientName: await patientName(ctx, q, me.id), date, slot, reason } });
    await q.query(`insert into appointments values ($1,$2,$3,$4,$5,'waiting')`, [rid, c.id, me.id, date, token]);
    await log(q, me.id, 'Appointment booked', me.id);
    return { rid, token, notify: [c.id, me.id] };
  });
}
async function clinicPatients(q, clinicId, date) {
  return (await q.query('select distinct patient_id from appointments where clinic_id=$1 and date=$2', [clinicId, date])).map((r) => r.patient_id);
}
export async function cancelAppointment(ctx, me, rid) {
  const [a] = await ctx.db.query(`update appointments set state='cancelled' where rid=$1 and patient_id=$2 and state='waiting' returning *`, [String(rid), me.id]);
  if (!a) fail('This appointment can no longer be cancelled.');
  await log(ctx.db, me.id, 'Appointment cancelled', me.id);
  return { notify: [a.clinic_id, ...(await clinicPatients(ctx.db, a.clinic_id, a.date))] };
}
export async function setQueueState(ctx, me, rid, state) {
  oneOf(state, ['in', 'missed'], 'Status');
  return ctx.db.tx(async (q) => {
    const [a] = await q.query('select * from appointments where rid=$1 and clinic_id=$2 for update', [String(rid), me.id]);
    if (!a || a.state !== 'waiting') fail('This patient is no longer waiting.');
    if (a.date !== isoDate()) fail('This booking is not for today.');
    if (state === 'in') await q.query(`update appointments set state='done' where clinic_id=$1 and state='in'`, [me.id]);
    await q.query('update appointments set state=$2 where rid=$1', [a.rid, state]);
    await log(q, me.id, state === 'in' ? `Called in token ${a.token}` : 'Queue updated', a.patient_id);
    return { notify: [me.id, ...(await clinicPatients(q, me.id, a.date))] };
  });
}

/* ---------- the visit ---------- */
const words = (s) => s.toLowerCase().normalize('NFC').split(/[\s.,]+/).filter((w) => [...w].length > 1);
export async function saveVisit(ctx, me, b) {
  const complaint = text(b.complaint, 'Complaint', { max: 2000, required: true }), diagnosis = text(b.diagnosis, 'Diagnosis', { max: 500, required: true });
  const advice = text(b.advice, 'Advice', { max: 2000 }), reason = text(b.reason, 'Reason for tests', { max: 300 });
  if (!Array.isArray(b.items) || b.items.length > 20 || !Array.isArray(b.tests) || b.tests.length > 20) fail('Medicines or tests are not valid.');
  const items = b.items.map((i) => ({ name: text(i?.name, 'Medicine', { max: 120, required: true }), dose: text(i.dose, 'Dose', { max: 120 }), days: text(i.days, 'Days', { max: 10 }) }));
  if (new Set(items.map((i) => i.name.toLowerCase())).size < items.length) fail('The same medicine is written twice. Put it on one line.');
  const tests = [...new Set(b.tests.map((t) => text(t, 'Test', { max: 80, required: true })))];
  const followUp = b.followUp ? dateFromToday(b.followUp, 'The follow-up date', 730) : '';
  return ctx.db.tx(async (q) => {
    const pid = await findPatient(ctx, q, b.pid) || fail('Patient ID not found. Ask the patient for their ID.');
    const name = await patientName(ctx, q, pid), typed = words(text(b.pname, 'Patient name', { max: 80, required: true }));
    // Guards against writing in the wrong patient's record.
    if (!typed.some((w) => words(name).includes(w)) && text(b.pname, '').toLowerCase() !== name.toLowerCase()) fail('This name does not match that patient ID. Check both with the patient.');
    let appt = null;
    if (b.apptRid) {
      [appt] = await q.query(`select * from appointments where rid=$1 and clinic_id=$2 and patient_id=$3 for update`, [String(b.apptRid), me.id, pid]);
      if (!appt) fail('That booking belongs to a different patient. Press Clear and start again.');
    }
    const base = { patientId: pid, clinicId: me.id, share: [me.id] };
    const visit = await createRecord(ctx, q, { ...base, kind: 'visit', data: { patientName: name, complaint, diagnosis, advice, items, tests, followUp } });
    if (items.length) await createRecord(ctx, q, { ...base, kind: 'rx', visit, data: { patientName: name, items } });
    for (const test of tests) await createRecord(ctx, q, { ...base, kind: 'scanreq', visit, data: { patientName: name, test, reason } });
    if (appt) await q.query(`update appointments set state='done' where rid=$1`, [appt.rid]);
    await log(q, me.id, 'Encrypted record created', pid);
    return { rid: visit, notify: [me.id, pid, ...(appt ? await clinicPatients(q, me.id, appt.date) : [])] };
  });
}

/* ---------- medicines and tests ---------- */
export async function sendTo(ctx, me, b) {
  return ctx.db.tx(async (q) => {
    const [row] = await q.query(`${FULL} where r.rid=$1 and r.patient_id=$2 and r.kind in ('rx','scanreq') for update of r`, [String(b.rid), me.id]);
    if (!row) fail('Record not found.', 404);
    const isRx = row.kind === 'rx';
    const [to] = await q.query(`select id from accounts where id=$1 and role=$2 and status='active'`, [String(b.to), isRx ? 'pharmacy' : 'scan']);
    if (!to) fail('This partner is not available.');
    if (isRx ? row.meta.orderTo || row.meta.dispensedAt : row.meta.bookTo || row.meta.claimedAt) fail('This was already sent or used.');
    await grant(q, row.rid, to.id);
    if (isRx) {
      const mode = oneOf(b.mode, ['pickup', 'delivery'], 'Pickup or delivery');
      const address = mode === 'delivery' ? text(b.address, 'Delivery address', { max: 400, required: true }) : '';
      const [prof] = await q.query(`${FULL} where r.patient_id=$1 and r.kind='profile'`, [me.id]);
      const { name, phone } = open1(ctx, prof);
      await setMeta(q, row.rid, { orderTo: to.id, mode, dstate: 'new' });
      await createRecord(ctx, q, { kind: 'order', ref: row.rid, patientId: me.id, share: [to.id], data: { patientName: name, pharmacyId: to.id, mode, address, phone } });
    } else await setMeta(q, row.rid, { bookTo: to.id });
    await log(q, me.id, isRx ? 'Medicine order sent' : 'Test booking sent', me.id);
    return { notify: [me.id, to.id, row.clinic_id] };
  });
}
export async function scan(ctx, me, code) {
  const m = /HN1\|(R-[0-9a-f]{16})\|[A-Za-z0-9_-]{24}/.exec(String(code ?? ''));
  if (!m) fail('This is not a code from this network.');
  const [row] = await ctx.db.query(`${FULL} where r.rid=$1`, [m[1]]);
  if (!row || !same(m[0], qrCode(ctx, m[1]))) fail('No record found for this code.');
  const kind = me.role === 'pharmacy' ? 'rx' : 'scanreq';
  if (row.kind !== kind) fail(`This QR code is not a ${kind === 'rx' ? 'prescription' : 'test order'}.`);
  const p = open1(ctx, row);
  await log(ctx.db, me.id, 'QR code opened', row.patient_id);
  return { kind, rid: row.rid, code: m[0], p, meta: publicMeta(row, p) };
}
export async function dispense(ctx, me, b) {
  return ctx.db.tx(async (q) => {
    const row = await lockRecord(ctx, q, me, b.rid, 'rx', b.code), p = open1(ctx, row);
    if (row.meta.dispensedAt) fail('This prescription was already given in full.');
    const before = row.meta.given || [];
    const now = Array.isArray(b.items) ? [...new Set(b.items)].filter((i) => Number.isInteger(i) && p.items[i] && !before.includes(i)) : [];
    if (!now.length) fail('Tick at least one medicine to give.');
    const given = [...before, ...now], full = given.length === p.items.length;
    await setMeta(q, row.rid, { given, ...(full && { dispensedAt: Date.now() }) });
    await grant(q, row.rid, me.id);
    await createRecord(ctx, q, { kind: 'dispensed', ref: row.rid, patientId: row.patient_id, clinicId: row.clinic_id, share: [row.clinic_id, me.id],
      data: { patientName: p.patientName, pharmacyId: me.id, items: now.map((i) => p.items[i]), partial: !full } });
    await log(q, me.id, full ? 'Prescription given in full' : 'Prescription given in part', row.patient_id);
    return { full, notify: [me.id, row.patient_id, row.clinic_id, row.meta.orderTo] };
  });
}
const NEXT = { pickup: ['new', 'ready', 'done'], delivery: ['new', 'packed', 'out', 'done'] };
export async function setOrderState(ctx, me, rid, state) {
  return ctx.db.tx(async (q) => {
    const row = await lockRecord(ctx, q, me, rid, 'rx');
    if (row.meta.orderTo !== me.id) fail('Record not found.', 404);
    const steps = NEXT[row.meta.mode];
    if (steps.indexOf(state) !== steps.indexOf(row.meta.dstate) + 1) fail('This order was already updated.');
    await setMeta(q, row.rid, { dstate: state });
    await log(q, me.id, 'Order status updated', row.patient_id);
    return { notify: [me.id, row.patient_id] };
  });
}
export async function acceptTest(ctx, me, b) {
  const when = `${dateFromToday(b.date, 'The test date')} ${oneOf(b.time, SLOTS, 'Time')}`;
  return ctx.db.tx(async (q) => {
    const row = await lockRecord(ctx, q, me, b.rid, 'scanreq', b.code), p = open1(ctx, row);
    if (row.meta.claimedAt) fail('This test order was already booked.');
    await setMeta(q, row.rid, { claimedAt: Date.now() });
    await grant(q, row.rid, me.id);
    await createRecord(ctx, q, { kind: 'scanacc', ref: row.rid, patientId: row.patient_id, clinicId: row.clinic_id, share: [row.clinic_id, me.id],
      data: { patientName: p.patientName, scanId: me.id, test: p.test, reason: p.reason, when } });
    await log(q, me.id, 'Test booked', row.patient_id);
    return { when, notify: [me.id, row.patient_id, row.clinic_id, row.meta.bookTo] };
  });
}
export async function uploadReport(ctx, me, b) {
  const findings = text(b.findings, 'Findings', { max: 10000, required: true });
  let file = null;
  if (b.file) {
    const check = FILE_TYPES[b.file.mime], body = Buffer.from(String(b.file.data ?? ''), 'base64');
    if (!check || !check(body)) fail('The report file must be a PDF, JPG or PNG.');
    if (body.length > MAX_FILE) fail('The report file must be smaller than 5 MB.');
    file = { mime: b.file.mime, body };
  }
  return ctx.db.tx(async (q) => {
    const booking = open1(ctx, await lockRecord(ctx, q, me, b.rid, 'scanacc'));
    if (booking.scanId !== me.id) fail('Record not found.', 404);
    if ((await q.query(`select 1 from records where ref=$1 and kind='scanrep'`, [booking.ref])).length) fail('A report was already uploaded for this test.');
    const rid = await createRecord(ctx, q, { kind: 'scanrep', ref: booking.ref, patientId: booking.patientId, clinicId: booking.clinicId, share: [booking.clinicId, me.id],
      data: { patientName: booking.patientName, scanId: me.id, test: booking.test, findings } });
    if (file) {
      const id = newId('F-');
      await q.query('insert into files values ($1,$2,$3,$4)', [id, rid, file.mime, encrypt(await patientKey(ctx, q, booking.patientId), file.body, id)]);
    }
    await setMeta(q, booking.ref, { reported: Date.now() });
    await log(q, me.id, 'Report uploaded', booking.patientId);
    return { notify: [me.id, booking.patientId, booking.clinicId] };
  });
}

/* ---------- access requests ---------- */
const SCOPE = { clinic: 'history', pharmacy: 'rx', scan: 'tests' };
const lookupLimit = limiter(30, 15 * 60000);
export async function lookup(ctx, me, query) {
  lookupLimit(me.id);
  const pid = await findPatient(ctx, ctx.db, query);
  await log(ctx.db, me.id, 'Looked up a patient', pid);
  return { pid: pid || fail('No patient with that ID or phone number.', 404) };
}
export async function askAccess(ctx, me, pidRaw) {
  lookupLimit(me.id);
  return ctx.db.tx(async (q) => {
    const pid = await findPatient(ctx, q, pidRaw) || fail('No patient with that ID or phone number.', 404);
    await q.query(`insert into requests (id, ts, from_id, patient_id, scope, status) values ($1,$2,$3,$4,$5,'pending')
      on conflict (from_id, patient_id) where status='pending' do update set ts=excluded.ts`, [newId('Q-'), Date.now(), me.id, pid, SCOPE[me.role]]);
    await log(q, me.id, `Asked a patient for access (${SCOPE[me.role]})`, pid);
    return { notify: [me.id, pid] };
  });
}
export async function answerRequest(ctx, me, id, approve) {
  return ctx.db.tx(async (q) => {
    const [r] = await q.query(`select * from requests where id=$1 and status='pending' for update`, [String(id)]);
    if (!r || (r.patient_id !== me.id && !(await caresFor(q, me.id, r.patient_id)))) fail('This request was already answered.', 404);
    let n = 0;
    if (approve) {
      const kinds = r.scope === 'history' ? [...HISTORY, 'profile'] : r.scope === 'rx' ? ['rx'] : ['scanreq'];
      const rows = await q.query('select rid, meta from records where patient_id=$1 and kind = any($2)', [r.patient_id, kinds]);
      for (const row of rows) if (r.scope === 'history' || !(row.meta.dispensedAt || row.meta.claimedAt)) n += await grant(q, row.rid, r.from_id);
    }
    await q.query('update requests set status=$2, done=$3, n=$4 where id=$1', [r.id, approve ? 'approved' : 'declined', Date.now(), n]);
    await log(q, me.id, approve ? 'Approved an access request' : 'Declined an access request', r.patient_id);
    return { n, from: r.from_id, notify: [r.from_id, r.patient_id, me.id] };
  });
}

/* ---------- family and emergency ---------- */
export async function addCaregiver(ctx, me, b) {
  const rel = oneOf(b.rel, RELATIONS, 'Relation');
  lookupLimit(me.id);
  return ctx.db.tx(async (q) => {
    const cid = await findPatient(ctx, q, b.phone) || fail('No HealthAdda account uses this number. Ask them to create one first.');
    if (cid === me.id) fail('You cannot add yourself.');
    const added = await q.query('insert into caregivers values ($1,$2,$3,$4) on conflict do nothing returning 1', [me.id, cid, rel, Date.now()]);
    if (!added.length) fail('This person is already your caregiver.');
    await log(q, me.id, 'Caregiver added', me.id);
    return { notify: [me.id, cid] };
  });
}
export async function removeCaregiver(ctx, me, id) {
  await ctx.db.query('delete from caregivers where patient_id=$1 and caregiver_id=$2', [me.id, String(id)]);
  await log(ctx.db, me.id, 'Caregiver removed', me.id);
  return { notify: [me.id, String(id)] };
}
export async function saveEmergency(ctx, me, b) {
  const data = {
    blood: oneOf(b.blood ?? '', ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'], 'Blood group'), allergies: text(b.allergies, 'Allergies', { max: 500 }),
    conditions: text(b.conditions, 'Conditions', { max: 500 }), meds: text(b.meds, 'Medicines', { max: 1000 }), contact: text(b.contact, 'Emergency contact', { max: 200 }),
  };
  return ctx.db.tx(async (q) => {
    await q.query(`delete from records where patient_id=$1 and kind='emergency'`, [me.id]);
    await createRecord(ctx, q, { kind: 'emergency', patientId: me.id, data: { patientName: await patientName(ctx, q, me.id), ...data } });
    await log(q, me.id, 'Emergency summary saved', me.id);
    return { notify: [me.id] };
  });
}
const emergencyLimit = limiter(10, 60 * 60000);
export async function openEmergency(ctx, me, b) {
  emergencyLimit(me.id);
  const reason = oneOf(b.reason, EMERGENCY_REASONS, 'Reason');
  return ctx.db.tx(async (q) => {
    const pid = await findPatient(ctx, q, b.pid) || fail('No patient with that ID or phone number.', 404);
    const [row] = await q.query(`${FULL} where r.patient_id=$1 and r.kind='emergency'`, [pid]);
    if (!row) fail('This patient has not added an emergency summary. Call 112 for an emergency.', 404);
    // The alert is saved in the same transaction: the summary is never shown without telling the family.
    await q.query('insert into alerts values ($1,$2,$3,$4,$5)', [newId('AL-'), Date.now(), pid, me.id, reason]);
    await log(q, me.id, 'EMERGENCY access to a patient summary', pid);
    return { em: open1(ctx, row), notify: [pid] };
  });
}
export async function ackAlert(ctx, me, id) {
  const [a] = await ctx.db.query('select patient_id from alerts where id=$1', [String(id)]);
  if (!a || (a.patient_id !== me.id && !(await caresFor(ctx.db, me.id, a.patient_id)))) fail('Alert not found.', 404);
  await ctx.db.query('insert into alert_acks values ($1,$2) on conflict do nothing', [String(id), me.id]);
}
export async function confirmReminder(ctx, me, rid) {
  const rows = await ctx.db.query(`update records set meta = meta || $3::text::jsonb where rid=$1 and patient_id=$2 and kind in ('visit','scanacc') returning rid`, [String(rid), me.id, JSON.stringify({ confirmed: Date.now() })]);
  if (!rows.length) fail('Record not found.', 404);
  await log(ctx.db, me.id, 'Reminder confirmed', me.id);
}
export async function caregiversOf(q, ids) {
  return (await q.query('select caregiver_id from caregivers where patient_id = any($1)', [ids])).map((r) => r.caregiver_id);
}
