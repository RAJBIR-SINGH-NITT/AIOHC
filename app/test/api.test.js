import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';
import { loadConfig } from '../server/config.js';
import { isoDate } from '../server/util.js';

let t;
before(async () => { t = await startApp(); });
after(() => t.stop());

const kinds = (s) => s.mine.map((p) => p.kind);
const visit = (over) => ({ pid: 'PAT-1001', pname: 'Sample Patient A', complaint: 'Cough', diagnosis: 'Cold', items: [{ name: 'Syrup', dose: '5 ml', days: '3' }, { name: 'Tablet', dose: '1', days: '3' }], tests: ['X-ray'], ...over });

test('the whole journey reaches every portal', async () => {
  const [pat, clinic, shop, lab] = await Promise.all([t.patient('9000000001'), t.partner('CLN-001', 'clinic'), t.partner('PHR-001', 'pharmacy'), t.partner('SCN-001', 'scan')]);
  const b = await pat.ok('appointments', { clinic: 'CLN-001', date: isoDate(), slot: '11:00', reason: 'Cough' });
  assert.equal(b.token, 3);
  let q = (await pat.state()).records.find((r) => r.rid === b.rid).appt;
  assert.equal(q.ahead, 2);

  const first = (await clinic.state()).records.filter((r) => r.appt).sort((x, y) => x.appt.token - y.appt.token)[0];
  await clinic.ok(`appointments/${first.rid}/state`, { state: 'missed' });
  await clinic.ok(`appointments/${b.rid}/state`, { state: 'in' });
  q = (await pat.state()).records.find((r) => r.rid === b.rid).appt;
  assert.equal(q.state, 'in');

  await clinic.ok('visits', visit({ apptRid: b.rid }));
  let s = await pat.state();
  assert.equal(s.records.find((r) => r.rid === b.rid).appt.state, 'done');
  const rx = s.mine.find((p) => p.kind === 'rx' && p.items[0].name === 'Syrup'), tr = s.mine.find((p) => p.kind === 'scanreq' && p.test === 'X-ray');

  // The shop scans the QR, gives one medicine, then the other.
  assert.equal((await shop.post('dispense', { rid: rx.rid, items: [0] })).status, 404, 'no access without the code');
  const sc = await shop.ok('scan', { code: rx.code });
  assert.equal((await shop.ok('dispense', { rid: rx.rid, code: sc.code, items: [0] })).full, false);
  assert.equal((await shop.post('dispense', { rid: rx.rid, items: [0] })).status, 400, 'the same medicine is not given twice');
  assert.equal((await shop.ok('dispense', { rid: rx.rid, items: [1] })).full, true);
  assert.equal((await shop.post('dispense', { rid: rx.rid, items: [1] })).status, 400);

  // The lab gets the booking from the patient and uploads a file.
  await pat.ok('send', { rid: tr.rid, to: 'SCN-001' });
  await lab.ok('tests/accept', { rid: tr.rid, date: isoDate(), time: '16:00' });
  const acc = (await lab.state()).mine.find((p) => p.kind === 'scanacc' && p.ref === tr.rid);
  const pdf = Buffer.from('%PDF-1.4 made-up report');
  assert.equal((await lab.post('reports', { rid: acc.rid, findings: 'Clear', file: { mime: 'application/pdf', data: Buffer.from('<script>').toString('base64') } })).status, 400);
  await lab.ok('reports', { rid: acc.rid, findings: 'Clear', file: { mime: 'application/pdf', data: pdf.toString('base64') } });
  assert.equal((await lab.post('reports', { rid: acc.rid, findings: 'Again' })).status, 400);
  const rep = (await clinic.state()).mine.find((p) => p.kind === 'scanrep' && p.ref === tr.rid);
  assert.equal(rep.findings, 'Clear');
  assert.deepEqual((await pat.get('files/' + rep.files[0].id)).body, pdf);
  assert.equal((await shop.get('files/' + rep.files[0].id)).status, 404);
  assert.equal((await (await t.patient('9000000002')).get('files/' + rep.files[0].id)).status, 404);
});

test('delivery orders move one step at a time and hide the address from others', async () => {
  const pat = await t.patient('9000000002'), shop = await t.partner('PHR-001', 'pharmacy'), other = await t.partner('PHR-002', 'pharmacy');
  const rx = (await pat.state()).mine.find((p) => p.kind === 'rx');
  assert.equal((await pat.post('send', { rid: rx.rid, to: 'PHR-001', mode: 'delivery', address: '' })).status, 400);
  await pat.ok('send', { rid: rx.rid, to: 'PHR-001', mode: 'delivery', address: '1 Test Street' });
  assert.equal((await pat.post('send', { rid: rx.rid, to: 'PHR-002', mode: 'pickup' })).status, 400);
  assert.equal((await shop.state()).mine.find((p) => p.kind === 'order').address, '1 Test Street');
  assert.deepEqual((await other.state()).mine, []);
  assert.equal((await shop.post(`orders/${rx.rid}/state`, { state: 'done' })).status, 400);
  await shop.ok(`orders/${rx.rid}/state`, { state: 'packed' });
  assert.equal((await other.post(`orders/${rx.rid}/state`, { state: 'out' })).status, 404);
});

test('a clinic sees history only after the patient or caregiver approves', async () => {
  const clinic = await t.partner('CLN-001', 'clinic'), son = await t.patient('9000000004'), stranger = await t.patient('9000000003');
  const old = (s) => s.mine.filter((p) => p.patientId === 'PAT-1001' && p.clinicId === 'CLN-002').length;
  assert.equal((await clinic.ok('lookup', { q: '90000 00001' })).pid, 'PAT-1001');
  assert.equal(old(await clinic.state()), 0);
  await clinic.ok('requests', { pid: 'PAT-1001' });
  await clinic.ok('requests', { pid: 'PAT-1001' });
  const reqs = (await son.state()).requests.filter((r) => r.status === 'pending');
  assert.equal(reqs.length, 1);
  assert.equal((await stranger.post(`requests/${reqs[0].id}/approve`)).status, 404);
  await son.ok(`requests/${reqs[0].id}/approve`);
  assert.equal(old(await clinic.state()), 6);
  assert.equal((await son.post(`requests/${reqs[0].id}/approve`)).status, 404);
});

test('a removed caregiver loses all access', async () => {
  const pat = await t.patient('9123456701', 'Asha Parent'), son = await t.patient('9123456702', 'Ravi Son');
  await pat.ok('caregivers', { phone: '9123456702', rel: 'Son' });
  assert.ok((await son.state()).mine.some((p) => p.patientId === pat.id));
  await pat.ok(`caregivers/${son.id}/remove`);
  assert.ok(!(await son.state()).mine.some((p) => p.patientId === pat.id));
});

test('emergency access shows only the summary and always alerts the family', async () => {
  const clinic = await t.partner('CLN-002', 'clinic'), son = await t.patient('9000000004'), pat = await t.patient('9000000001');
  assert.ok(!kinds(await clinic.state()).includes('emergency'));
  const r = await clinic.ok('emergency', { pid: 'PAT-1001', reason: 'Patient is unconscious' });
  assert.equal(r.em.blood, 'B+');
  const alert = (await son.state()).alerts[0];
  assert.equal(alert.from, 'CLN-002');
  await son.ok(`alerts/${alert.id}/ack`);
  assert.equal((await son.state()).alerts.length, 0);
  assert.equal((await pat.state()).alerts.length, 1, 'the patient still sees it');
  assert.equal((await clinic.post('emergency', { pid: 'PAT-1003', reason: 'Patient is unconscious' })).status, 404);
});

test('the administrator is never sent a patient record', async () => {
  const admin = await t.admin(), s = await admin.state();
  assert.deepEqual(s.mine, []);
  assert.ok(!JSON.stringify(s).match(/PAT-|Sample Patient|9000000/));
  assert.equal((await admin.get('records/' + s.sealed[0].rid)).status, 403);
  for (const path of ['lookup', 'scan', 'requests', 'emergency', 'visits']) assert.equal((await admin.post(path, {})).status, 403);
});

test('nothing medical or personal is readable in the database', async () => {
  const rows = [];
  for (const table of ['accounts', 'records', 'files', 'activity', 'otps', 'sessions', 'appointments', 'requests']) {
    for (const r of await t.ctx.db.query(`select * from ${table}`)) rows.push(Object.values(r).map((v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : JSON.stringify(v))).join(' '));
  }
  const all = rows.join('\n');
  assert.ok(rows.length > 40);
  for (const secret of ['Sample Patient', '9000000001', 'Paracetamol', 'Viral fever', 'Penicillin', 'Test Street', '%PDF', 'demo1234']) assert.ok(!all.includes(secret), secret);
});

test('roles cannot do each other\'s work', async () => {
  const pat = await t.patient('9000000003'), shop = await t.partner('PHR-002', 'pharmacy'), clinic2 = await t.partner('CLN-002', 'clinic');
  assert.equal((await pat.post('visits', visit())).status, 403);
  assert.equal((await pat.post('admin/settings', { key: 'announce', value: 'x' })).status, 403);
  assert.equal((await shop.post('emergency', { pid: 'PAT-1001', reason: 'Patient is unconscious' })).status, 403);
  const appt = (await pat.state()).records.find((r) => r.appt);
  assert.equal((await clinic2.post(`appointments/${appt.rid}/state`, { state: 'missed' })).status, 400);
  assert.equal((await t.client().get('state')).status, 401);
});

test('a visit cannot be written for the wrong patient', async () => {
  const clinic = await t.partner('CLN-002', 'clinic');
  assert.equal((await clinic.post('visits', visit({ pname: 'Kumar' }))).status, 400);
  const s = await clinic.state(), foreign = (await (await t.partner('CLN-001', 'clinic')).state()).records.find((r) => r.appt);
  assert.equal((await clinic.post('visits', visit({ apptRid: foreign.rid }))).status, 400);
  assert.equal((await clinic.state()).mine.length, s.mine.length);
});

test('a changed or made-up QR code opens nothing', async () => {
  const pat = await t.patient('9000000002'), lab = await t.partner('SCN-002', 'scan');
  const tr = (await pat.state()).mine.find((p) => p.kind === 'scanreq'), rx = (await pat.state()).mine.find((p) => p.kind === 'rx');
  assert.equal((await lab.post('scan', { code: tr.code.slice(0, -1) + (tr.code.endsWith('A') ? 'B' : 'A') })).status, 400);
  assert.equal((await lab.post('scan', { code: rx.code })).status, 400);
  assert.equal((await lab.ok('scan', { code: tr.code })).p.test, 'Lipid profile');
});

test('sign-in codes: wrong tries are limited, used once, and unknown numbers are not revealed', async () => {
  const c = t.client(), phone = '9111111111';
  const { testCode } = await c.ok('otp/send', { phone });
  const wrong = testCode === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) assert.equal((await c.post('otp/verify', { phone, code: wrong })).status, 400);
  assert.equal((await c.post('otp/verify', { phone, code: testCode, name: 'X Y' })).status, 429);
  const again = await c.ok('otp/send', { phone });
  assert.equal((await c.post('otp/verify', { phone, code: again.testCode })).status, 404);
  assert.equal((await c.post('otp/verify', { phone, code: again.testCode, name: 'X Y' })).status, 400, 'a code works once');
  for (let i = 0; i < 3; i++) await c.ok('otp/send', { phone });
  assert.equal((await c.post('otp/send', { phone })).status, 429);
});

test('partners: invite code, activation, lockout, suspension', async () => {
  const admin = await t.admin(), inv = await admin.ok('admin/partners', { role: 'clinic', name: 'New Clinic', area: 'Tennur' });
  assert.equal(inv.id, 'CLN-003');
  const c = t.client();
  assert.equal((await c.post('activate', { id: inv.id, code: 'WRONGCODE1', pass: 'longenough' })).status, 400);
  await c.ok('activate', { id: inv.id, code: inv.code.toLowerCase(), pass: 'longenough' });
  assert.equal((await c.post('activate', { id: inv.id, code: inv.code, pass: 'another-pass' })).status, 400, 'a code works once');
  const p = await t.partner(inv.id, 'clinic', 'longenough');
  await admin.ok(`admin/partners/${inv.id}/status`, { status: 'suspended' });
  assert.equal((await p.get('state')).status, 401);
  await admin.ok(`admin/partners/${inv.id}/status`, { status: 'active' });
  for (let i = 0; i < 5; i++) assert.equal((await c.post('login', { id: inv.id, role: 'clinic', pass: 'nope' })).status, 401);
  assert.equal((await c.post('login', { id: inv.id, role: 'clinic', pass: 'longenough' })).status, 429);
});

test('closing a portal signs its users out', async () => {
  const admin = await t.admin(), lab = await t.partner('SCN-002', 'scan');
  await admin.ok('admin/settings', { key: 'open.scan', value: false });
  assert.equal((await lab.get('state')).status, 401);
  assert.equal((await t.client().post('login', { id: 'SCN-002', role: 'scan', pass: 'demo1234' })).status, 403);
  await admin.ok('admin/settings', { key: 'open.scan', value: true });
  assert.equal((await lab.get('state')).status, 200);
});

test('many people booking at once each get their own token', async () => {
  const people = [];
  for (let i = 0; i < 8; i++) people.push(await t.patient('98765000' + (10 + i), 'Person ' + 'ABCDEFGH'[i]));
  const got = await Promise.all(people.map((p) => p.ok('appointments', { clinic: 'CLN-002', date: isoDate(), slot: '09:00' })));
  assert.deepEqual(got.map((g) => g.token).sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
  const twice = await Promise.all([1, 2, 3].map(() => people[0].post('appointments', { clinic: 'CLN-001', date: isoDate(), slot: '09:00' })));
  assert.equal(twice.filter((r) => r.status === 200).length, 1);
});

test('production refuses to start without its secrets or with fake sign-in codes', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: 'postgres://x', APP_KEY: Buffer.alloc(32, 1).toString('base64') };
  assert.throws(() => loadConfig({ ...env, APP_KEY: '' }), /APP_KEY/);
  assert.throws(() => loadConfig(env), /SMS provider/);
  assert.throws(() => loadConfig({ ...env, TEST_MODE: '1' }), /ADMIN_PASSCODE/);
  assert.equal(loadConfig({ ...env, TEST_MODE: '1', ADMIN_PASSCODE: 'eight-or-more' }).testMode, true);
});
