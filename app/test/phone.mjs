// The try-out build on one phone: one person plays everyone, with no server at all, then works offline.
// Build first (npm run build:phone). Needs Playwright. Run: node test/phone.mjs [screenshot folder]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../staneal');
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', wasm: 'application/wasm', woff2: 'font/woff2', webmanifest: 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname.replace(/^\/staneal\//, '') || 'index.html'));
  try { const body = await readFile(file); res.writeHead(200, { 'content-type': TYPES[file.split('.').pop()] || 'application/octet-stream' }).end(body); } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}/staneal/`;
const shots = process.argv[2]; if (shots) mkdirSync(shots, { recursive: true });
const browser = await chromium.launch(), errors = [];
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const p = await context.newPage();
p.setDefaultTimeout(8000);
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const see = (text) => p.getByText(text).first().waitFor();
const press = (name) => p.getByRole('button', { name }).first().click();
const tab = (name) => p.getByRole('tab', { name }).click();
const openLast = () => p.getByRole('button', { name: 'Open', exact: true }).last().click();
const fits = async (where) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${where} scrolls sideways`);
const shot = async (name) => { await fits(name); if (shots) { await p.waitForTimeout(650); await p.screenshot({ path: `${shots}/${name}.png` }); } };
async function be(n) {
  await p.locator('[data-act=sheet][data-s=try]').first().click();
  await p.locator(`#sheet [data-i="${n - 1}"]`).click();
  await p.locator('#sheet .panel').waitFor({ state: 'detached' });
}
try {
  await p.goto(url); await p.locator('.welcome').waitFor(); await p.waitForFunction(() => !document.body.classList.contains('booting')); await p.waitForTimeout(700);
  await shot('01-welcome');
  await p.locator('[data-act=sheet][data-s=try]').click(); await shot('02-try'); await press('Close');
  await be(1); await shot('03-patient');
  await press('Book a doctor'); await p.fill('#b-r', 'Cough for three days'); await shot('04-book'); await press('Book and get token'); await see('You are booked'); await shot('05-booked'); await press('Done');
  // Back goes to Home first, then the app stays open.
  await tab('My records'); await p.goBack(); await p.locator('.live').waitFor();

  await be(2); await shot('06-queue');
  await p.locator('tr', { hasText: 'Patient A' }).getByRole('button', { name: 'Call in' }).click();
  await p.fill('#v-diag', 'Chest infection'); await p.fill('[name=m0]', 'Amoxicillin 500 mg'); await p.fill('[name=d0]', '1-1-1 after food'); await p.fill('[name=n0]', '5');
  await p.getByText('More medicines').click(); await p.fill('[name=m5]', 'Paracetamol 500 mg'); await p.fill('[name=d5]', 'Only when needed');
  await p.getByLabel('X-ray').check(); await shot('07-prescribe'); await press('Save and send to patient'); await see('Saved and sent to the patient');

  await be(3);
  const rx = p.locator('.qrcard', { hasText: 'Amoxicillin' }), test = p.locator('.qrcard', { hasText: 'X-ray' });
  assert.match(await rx.textContent(), /Paracetamol/);
  await rx.getByText('Show QR code').click(); await rx.scrollIntoViewIfNeeded(); await shot('08-qr');
  await rx.getByText('Order medicines', { exact: true }).click(); await rx.getByText('Home delivery', { exact: true }).click(); await rx.locator('textarea').fill('12 Sample Street'); await rx.getByRole('button', { name: 'Send order' }).click(); await see('Order sent'); await press('Done');
  await test.getByText('Book this test').click(); await test.getByRole('button', { name: 'Book test' }).click(); await see('Test order sent'); await press('Done');

  await be(4); await openLast(); await press('Confirm booking'); await see('Test booked for');
  await tab('Accepted tests'); await p.locator('tr', { hasText: 'X-ray' }).getByText('Upload report').click(); await p.fill('textarea[name=findings]', 'Lungs clear.');
  await p.setInputFiles('input[name=file]', { name: 'xray.png', mimeType: 'image/png', buffer: await readFile(path.join(root, 'app-icon-192.png')) });
  await shot('09-lab'); await press('Upload to patient and doctor'); await see('Report uploaded to the patient');

  await be(5); await openLast(); await see('12 Sample Street'); await shot('10-shop'); await press(/^Mark given/); await see('given in full'); await press('Mark: Packed'); await see('Status updated');

  await be(3); await see('Packed'); await press('My reports'); await p.locator('details.rec', { hasText: 'X-ray' }).locator('summary').click(); await press('Open report file');
  assert.ok(await p.locator('#sheet img').evaluate(async (i) => { await i.decode(); return i.naturalWidth; }) === 192); await shot('11-report'); await press('Close');
  await tab('Home'); await p.evaluate(() => document.querySelector('#toast').replaceChildren()); await p.getByText('My journey').scrollIntoViewIfNeeded(); await shot('12-journey');

  await be(2); await tab('Patient history'); await p.fill('#lk', 'PAT-1002'); await p.getByRole('button', { name: 'Find', exact: true }).click(); await see('Patient found'); await shot('13-find');
  await be(6); await shot('14-family');
  await be(7); await shot('15-admin'); await tab('Privacy check'); await press('Try to open'); await see('Could not open'); await tab('Settings'); await shot('16-admin-settings');

  // Dark, Tamil and the largest letters together.
  await be(1); await p.locator('.avatar').click(); await press('Dark'); await press('Largest'); await press('தமிழ்'); await shot('17-settings-dark'); await p.locator('[data-act=sheetClose]').click(); await shot('18-dark-tamil');
  for (const t of await p.getByRole('tab').all()) { await t.click(); await fits(await t.textContent()); }
  await p.locator('.avatar').click(); await p.locator('[data-act=lang][data-l=en]').click(); await p.locator('[data-act=fs][data-s="0"]').click(); await p.locator('[data-act=sheetClose]').click();

  // With the internet off it still opens, and still remembers.
  await p.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return r && r.active; }, null, { timeout: 20000 });
  await p.reload(); await p.locator('.live, .tile').first().waitFor(); await p.waitForFunction(() => navigator.serviceWorker.controller);
  await context.setOffline(true); server.closeAllConnections(); await p.reload(); await p.locator('.tile').first().waitFor(); await tab('Home'); await see('Chest infection'); await shot('19-offline-dark');
  await context.setOffline(false);

  // Starting again brings back the sample data and signs everyone out.
  await p.locator('.avatar').click(); await press(/^Start again/); await press('Clear and start again'); await p.locator('.welcome').waitFor(); await be(1); assert.equal(await p.getByText('Chest infection').count(), 0);
  assert.deepEqual(errors, []);
  console.log('One phone played all seven steps, offline too.');
} finally { await browser.close(); server.close(); }
