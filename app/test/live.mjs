// Checks a hosted test server: a sample patient books, the clinic hears about it at once, and the booking is cancelled again.
// Run: node test/live.mjs https://staneal.onrender.com
import assert from 'node:assert/strict';

const base = new URL('/api/', process.argv[2]);
const say = (title, text) => console.log(process.env.CI ? `::notice title=${title}::${text}` : `${title}: ${text}`);
function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(new URL(url, base), { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { assert.match(c, /HttpOnly/i); assert.match(c, /Secure/i); cookie = c.split(';')[0]; }
    return r;
  };
  return {
    call, cookie: () => cookie,
    async ok(method, url, body) { const r = await call(method, url, body), out = await r.json(); assert.equal(r.status, 200, `${url}: ${out.error}`); return out; },
  };
}
const t0 = Date.now();
for (let i = 0; ; i++) { // the free server may need a minute to wake up
  const r = await fetch(new URL('/healthz', base)).then((x) => x.json()).catch(() => null);
  if (r?.ok) break;
  assert.ok(i < 30, 'the server did not wake up'); await new Promise((f) => setTimeout(f, 4000));
}
say('Server awake', `after ${Math.round((Date.now() - t0) / 1000)} seconds`);

const patient = client(), clinic = client(), stranger = client();
const { testCode } = await patient.ok('POST', 'otp/send', { phone: '9000000003' });
await patient.ok('POST', 'otp/verify', { phone: '9000000003', code: testCode });
await clinic.ok('POST', 'login', { role: 'clinic', id: 'CLN-002', pass: 'demo1234' });
assert.equal((await stranger.call('GET', 'state')).status, 401);
assert.notEqual((await stranger.call('POST', 'login', { role: 'admin', id: 'ADMIN-01', pass: 'admin1234' })).status, 200, 'the well-known administrator passcode works');

const stop = new AbortController(), stream = (await fetch(new URL('events', base), { headers: { cookie: clinic.cookie() }, signal: stop.signal })).body.getReader();
const heard = (async () => { for (;;) { const { value, done } = await stream.read(); if (done) throw new Error('live updates stopped'); if (/^data:/m.test(new TextDecoder().decode(value))) return Date.now(); } })();

const date = new Date(Date.now() + 5.5 * 3600e3 + 3 * 864e5).toISOString().slice(0, 10), reason = `Server check ${Date.now()}`;
const sent = Date.now(), booking = await patient.ok('POST', 'appointments', { clinic: 'CLN-002', date, slot: '12:00', reason });
try {
  const at = await Promise.race([heard, new Promise((_, no) => setTimeout(() => no(new Error('the clinic did not hear about the booking')), 15000))]);
  const seen = (await clinic.ok('GET', 'state')).mine.find((r) => r.rid === booking.rid);
  assert.equal(seen?.reason, reason);
  say('Booking shared', `the clinic heard about it ${at - sent} ms after it was sent`);
} finally {
  await patient.ok('POST', `appointments/${booking.rid}/cancel`, {}); stop.abort(); heard.catch(() => {});
}
say('Cleaned up', 'the check booking is cancelled');
