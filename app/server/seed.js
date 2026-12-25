import { hashPass, newInviteCode } from './crypto.js';
import { createPatient, log } from './accounts.js';
import { createRecord } from './records.js';
import { addDays, isoDate } from './util.js';

const DAY = 86400000;

/** First start: creates the administrator and, in test mode, made-up partners and patients. */
export async function prepare(ctx) {
  if ((await ctx.db.query(`select 1 from accounts where role='admin'`)).length) return;
  const { testMode, adminPasscode } = ctx.config;
  const pass = adminPasscode || (testMode ? 'admin1234' : newInviteCode() + newInviteCode());
  const adminHash = await hashPass(pass), testHash = testMode ? await hashPass('demo1234') : null;
  await ctx.db.tx(async (q) => {
    await q.query(`insert into accounts (id, role, status, name, pass_hash, created) values ('ADMIN-01','admin','active','Network administrator',$1,$2)`, [adminHash, Date.now()]);
    if (testMode) await seedSample(ctx, q, testHash);
  });
  if (!adminPasscode && !testMode) console.log(`Administrator ADMIN-01 created. Passcode (shown only once): ${pass}`);
}

async function seedSample(ctx, q, hash) {
  const partner = (id, role, name, area) => q.query(
    `insert into accounts (id, role, status, name, area, pass_hash, created) values ($1,$2,'active',$3,$4,$5,$6)`, [id, role, `${name} (sample)`, area, hash, Date.now()]);
  await partner('CLN-001', 'clinic', 'Kaveri Family Clinic', 'Thillai Nagar');
  await partner('CLN-002', 'clinic', 'Srirangam Health Centre', 'Srirangam');
  await partner('PHR-001', 'pharmacy', 'Lakshmi Medicals', 'Thillai Nagar');
  await partner('PHR-002', 'pharmacy', 'Srirangam Pharmacy', 'Srirangam');
  await partner('SCN-001', 'scan', 'Cauvery Diagnostics', 'Thillai Nagar');
  await partner('SCN-002', 'scan', 'Srirangam Lab and Scans', 'Srirangam');

  const A = 'PAT-1001', B = 'PAT-1002', C = 'PAT-1003', D = 'PAT-1004';
  await createPatient(ctx, q, { id: A, phone: '9000000001', name: 'Sample Patient A' });
  await createPatient(ctx, q, { id: B, phone: '9000000002', name: 'Sample Patient B' });
  await createPatient(ctx, q, { id: C, phone: '9000000003', name: 'Sample Patient C' });
  await createPatient(ctx, q, { id: D, phone: '9000000004', name: 'Sample Caregiver D' });
  await q.query('insert into caregivers values ($1,$2,$3,$4)', [A, D, 'Son', Date.now()]);
  await createRecord(ctx, q, { kind: 'emergency', patientId: A, data: { patientName: 'Sample Patient A', blood: 'B+', allergies: 'Penicillin', conditions: 'Type 2 diabetes, high blood pressure', meds: 'Metformin 500 mg twice a day; Amlodipine 5 mg in the morning', contact: 'Sample Caregiver D (son), 9000000004' } });

  // A finished journey at another clinic, so CLN-001 has a history to ask for.
  const past = Date.now() - 12 * DAY, t0 = isoDate(), patientName = 'Sample Patient A';
  const items = [{ name: 'Paracetamol 500 mg', dose: '1 tablet, twice a day', days: '3' }, { name: 'Oral rehydration salts', dose: '1 sachet in water, as needed', days: '3' }];
  const base = { patientId: A, clinicId: 'CLN-002' }, c2 = ['CLN-002'];
  const visit = await createRecord(ctx, q, { ...base, kind: 'visit', ts: past, share: c2, data: { patientName, complaint: 'Fever and body ache for two days', diagnosis: 'Viral fever', advice: 'Rest and fluids. Come back if fever continues.', items, tests: ['Complete blood count'], followUp: addDays(t0, 5) } });
  const rx = await createRecord(ctx, q, { ...base, kind: 'rx', visit, ts: past + 1, share: c2, meta: { given: [0, 1], dispensedAt: past + 3600e3 }, data: { patientName, items } });
  await createRecord(ctx, q, { ...base, kind: 'dispensed', ref: rx, ts: past + 3600e3, share: ['CLN-002', 'PHR-001'], data: { patientName, pharmacyId: 'PHR-001', items, partial: false } });
  const order = await createRecord(ctx, q, { ...base, kind: 'scanreq', visit, ts: past + 2, share: c2, meta: { claimedAt: past + 7200e3, reported: past + 9000e3 }, data: { patientName, test: 'Complete blood count', reason: 'Fever for two days' } });
  const lab = { patientName, scanId: 'SCN-001', test: 'Complete blood count' };
  await createRecord(ctx, q, { ...base, kind: 'scanacc', ref: order, ts: past + 7200e3, share: ['CLN-002', 'SCN-001'], data: { ...lab, reason: 'Fever for two days', when: `${isoDate(past)} 11:00` } });
  await createRecord(ctx, q, { ...base, kind: 'scanrep', ref: order, ts: past + 9000e3, share: ['CLN-002', 'SCN-001'], data: { ...lab, findings: 'Haemoglobin 13.2 g/dL. White cells 9,800 per microlitre. Platelets 2.1 lakh. Within normal limits.' } });

  // Two people waiting today.
  const waiting = [[B, 'Sample Patient B', '09:30', 'Blood pressure review'], [C, 'Sample Patient C', '10:00', 'Cough for one week']];
  for (const [i, [id, name, slot, reason]] of waiting.entries()) {
    const rid = await createRecord(ctx, q, { kind: 'appt', patientId: id, clinicId: 'CLN-001', share: ['CLN-001'], data: { patientName: name, date: t0, slot, reason } });
    await q.query(`insert into appointments values ($1,'CLN-001',$2,$3,$4,'waiting')`, [rid, id, t0, i + 1]);
  }
  await q.query(`insert into queue_days values ('CLN-001',$1,2)`, [t0]);

  // An open prescription and test order, ready to scan.
  const b = { patientId: B, clinicId: 'CLN-001', share: ['CLN-001'], ts: Date.now() - 30 * DAY }, nameB = 'Sample Patient B';
  const itemsB = [{ name: 'Amlodipine 5 mg', dose: '1 tablet in the morning', days: '30' }, { name: 'Atorvastatin 10 mg', dose: '1 tablet at night', days: '30' }];
  const v2 = await createRecord(ctx, q, { ...b, kind: 'visit', data: { patientName: nameB, complaint: 'Headache, high BP reading at home', diagnosis: 'High blood pressure', advice: 'Less salt, walk 30 minutes daily.', items: itemsB, tests: ['Lipid profile'], followUp: t0 } });
  await createRecord(ctx, q, { ...b, kind: 'rx', visit: v2, data: { patientName: nameB, items: itemsB } });
  await createRecord(ctx, q, { ...b, kind: 'scanreq', visit: v2, data: { patientName: nameB, test: 'Lipid profile', reason: 'Check cholesterol' } });
  await log(q, 'SYSTEM', 'Test data prepared');
}
