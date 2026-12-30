// The whole journey in real browsers: each person has their own separate browser, like separate phones and computers.
// Needs Playwright (npm i -g playwright). Run: node test/e2e.mjs [screenshot folder]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const t = await startApp();
const url = await t.app.listen({ port: 0, host: '127.0.0.1' });
const browser = await chromium.launch();
const errors = [];
async function device(opts = {}) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, ...opts })).newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text()); });
  await page.goto(url);
  return page;
}
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const see = (p, text) => p.getByText(text).first().waitFor({ timeout: 6000 });
const press = (p, name) => p.getByRole('button', { name }).first().click();
const tab = (p, name) => p.getByRole('tab', { name }).click();
const shot = (p, name) => shots && p.screenshot({ path: `${shots}/${name}.png` });
async function patientIn(p, number) {
  await press(p, 'Continue with mobile number');
  await p.fill('#li-phone', number); await press(p, 'Send OTP'); await press(p, 'Fill the code'); await press(p, 'Verify and sign in');
  await p.getByRole('tab', { name: 'My records' }).waitFor();
}
async function partnerIn(p, role, id, pass = 'demo1234') {
  await press(p, 'I work at a clinic, lab or shop'); await p.locator(`#sheet [data-role=${role}]`).click();
  await p.fill('#li-id', id); await p.fill('#li-pass', pass); await press(p, 'Sign in');
  await p.getByRole('tab').first().waitFor();
}

try {
  const [mother, son, clinic, lab, shop, admin] = await Promise.all([device(phone), device(phone), device(), device(), device(), device()]);
  await shot(mother, '01-home-phone'); await shot(clinic, '02-home');
  await patientIn(mother, '9000000001'); await patientIn(son, '9000000004');
  await partnerIn(clinic, 'clinic', 'CLN-001'); await partnerIn(lab, 'scan', 'SCN-001'); await partnerIn(shop, 'pharmacy', 'PHR-001'); await partnerIn(admin, 'admin', 'ADMIN-01', 'admin1234');

  // Mother books on her phone: it appears on the clinic's computer without a reload.
  await press(mother, 'Book a doctor');
  await mother.fill('#b-r', 'Cough for three days'); await press(mother, 'Book and get token');
  await see(mother, 'You are booked'); await mother.waitForTimeout(700); await shot(mother, '03a-booked'); await press(mother, 'Done'); await see(clinic, 'Cough for three days');
  await shot(mother, '03-token-phone'); await shot(clinic, '04-clinic-queue');

  // The clinic calls people in; her waiting time changes on its own.
  await clinic.locator('tr', { hasText: 'Patient B' }).getByRole('button', { name: 'Missed' }).click();
  await see(mother, '1 ahead of you.');
  await clinic.locator('tr', { hasText: 'Patient A' }).getByRole('button', { name: 'Call in' }).click();
  await see(mother, 'It is your turn');

  // The doctor asks for history while writing; the son approves; what the doctor typed is still there.
  await clinic.fill('#v-diag', 'Chest infection'); await clinic.fill('[name=m0]', 'Amoxicillin 500 mg');
  await press(clinic, /^Ask PAT-1001/);
  await see(son, 'Someone in your family needs your attention'); await press(son, 'Open My family');
  await shot(son, '05-family-phone');
  await press(son, /^Approve for/); await see(son, 'Shared 7 records');
  await clinic.locator('details.rec', { hasText: 'Srirangam Health Centre' }).first().waitFor();
  assert.equal(await clinic.inputValue('#v-diag'), 'Chest infection');
  assert.equal(await clinic.inputValue('[name=m0]'), 'Amoxicillin 500 mg');

  // A wrong name is stopped and nothing typed is lost.
  await clinic.fill('#v-name', 'Kumar'); await press(clinic, 'Save and send to patient');
  await see(clinic, 'does not match that patient ID');
  assert.equal(await clinic.inputValue('[name=m0]'), 'Amoxicillin 500 mg');
  await clinic.fill('#v-name', 'Sample Patient A');
  await clinic.fill('[name=d0]', '1 capsule, 3 times a day'); await clinic.fill('[name=n0]', '5');
  await clinic.getByLabel('X-ray').check();
  await clinic.fill('#v-fu', new Date(Date.now() + 6 * 864e5).toISOString().slice(0, 10));
  await shot(clinic, '06-prescription');
  await press(clinic, 'Save and send to patient'); await see(clinic, 'Saved and sent to the patient');

  // Medicines by home delivery, test at the lab.
  const rx = mother.locator('.qrcard', { hasText: 'Amoxicillin' }), test = mother.locator('.qrcard', { hasText: 'X-ray' });
  await rx.getByText('Order medicines', { exact: true }).click(); await rx.getByText('Home delivery', { exact: true }).click(); await rx.locator('textarea').fill('12 Sample Street, Thillai Nagar'); await rx.getByRole('button', { name: 'Send order' }).click();
  await see(mother, 'Order sent'); await press(mother, 'Done'); await test.getByText('Book this test').click(); await test.getByRole('button', { name: 'Book test' }).click(); await see(mother, 'Test order sent'); await press(mother, 'Done');
  await shop.getByRole('button', { name: 'Open', exact: true }).last().click(); await see(shop, '12 Sample Street'); await shot(shop, '07-shop'); await press(shop, /^Mark given/); await see(shop, 'given in full');
  await press(shop, 'Mark: Packed'); await see(mother, 'Packed');

  await lab.getByRole('button', { name: 'Open', exact: true }).last().click(); await press(lab, 'Confirm booking'); await see(lab, 'Test booked for');
  await tab(lab, 'Accepted tests'); await lab.locator('tr', { hasText: 'X-ray' }).getByText('Upload report').click();
  await lab.fill('textarea[name=findings]', 'Lungs clear.');
  await lab.setInputFiles('input[name=file]', { name: 'xray.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample') });
  await press(lab, 'Upload to patient and doctor'); await see(lab, 'Report uploaded to the patient');
  await press(mother, 'My reports'); await mother.locator('details.rec', { hasText: 'X-ray' }).locator('summary').click(); await press(mother, 'Open report file'); await see(mother, 'The report is ready to open'); await press(mother, 'Close'); await shot(mother, '08-report-phone');
  await tab(clinic, 'Patient flow'); await clinic.locator('details.rec', { hasText: 'Cauvery' }).first().waitFor(); await shot(clinic, '09-flow');

  // Scanning by pasted code, for a patient who has not sent anything.
  const other = await device(phone); await patientIn(other, '9000000002');
  const code = (await other.locator('.qrcard', { hasText: 'Amlodipine' }).locator('.codebox').textContent()).trim();
  await tab(shop, 'Prescriptions'); await shop.fill('#qr-code', code); await shop.locator('form[data-form=code] button').click(); await see(shop, 'Prescription opened');

  // Emergency access tells the family at once.
  await tab(clinic, 'Patient history'); await clinic.fill('#lk', '9000000001'); await clinic.getByRole('button', { name: 'Find', exact: true }).click();
  await see(clinic, 'Patient found'); await clinic.getByText('Emergency access').click(); await press(clinic, 'Open emergency summary');
  await see(clinic, 'Penicillin'); await see(son, 'Emergency summary opened'); await shot(clinic, '10-emergency');

  // Reminder, languages, and staying signed in after a reload.
  await tab(mother, 'Home'); await press(mother, 'Hear this reminder'); await press(mother, /Confirm/); await press(mother, 'Close'); await see(mother, 'Confirmed');
  await press(mother, 'Settings'); await press(mother, 'தமிழ்'); await shot(mother, '11a-settings'); await mother.locator('[data-act=sheetClose]').click(); await shot(mother, '11-tamil-phone');
  await mother.reload(); await mother.locator('.tile').first().waitFor();

  // A new patient, and a new partner with an invite code.
  const fresh = await device(phone); await press(fresh, 'Continue with mobile number'); await press(fresh, /New here/);
  await fresh.fill('#rg-name', 'Meena Test'); await fresh.fill('#rg-ph', '9445566778'); await press(fresh, 'Send OTP'); await press(fresh, 'Fill the code'); await press(fresh, 'Verify and create account'); await see(fresh, 'Your patient ID is PAT-');
  await tab(admin, 'Partners'); await admin.fill('#a-n', 'Test Clinic'); await admin.fill('#a-a', 'Tennur'); await press(admin, 'Add partner'); await see(admin, 'Invite code for CLN-003');
  const invite = await admin.locator('.idbox').textContent(); await shot(admin, '12-admin');
  const doc = await device(); await press(doc, 'I work at a clinic, lab or shop'); await doc.locator('#sheet [data-role=clinic]').click(); await press(doc, 'Activate invited ID');
  await doc.fill('#ac-id', 'CLN-003'); await doc.fill('#ac-code', invite); await doc.fill('#ac-pass', 'my-passcode'); await doc.fill('#ac-pass2', 'my-passcode'); await doc.locator('form button[type=submit]').click();
  await see(doc, 'is active'); await doc.fill('#li-pass', 'my-passcode'); await doc.locator('form button[type=submit]').click(); await see(doc, 'No bookings for today');
  await tab(admin, 'Privacy check'); await press(admin, 'Try to open'); await see(admin, 'Could not open'); await tab(admin, 'Overview'); await tab(admin, 'Activity');

  for (const p of [mother, son, fresh]) assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'a phone screen scrolls sideways');
  assert.deepEqual(errors, []);
  console.log('Journey passed in 9 separate browsers.');
} finally {
  await browser.close(); await t.stop();
}
