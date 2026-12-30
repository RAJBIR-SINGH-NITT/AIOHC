// The few node:crypto functions the server code uses, for the phone try-out version. Built on the audited @noble libraries.
import { gcm } from '@noble/ciphers/aes.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { Buffer as Base } from 'buffer';

// The browser Buffer has no base64url, so add it.
const toString = Base.prototype.toString, from = Base.from;
Base.prototype.toString = function (enc, ...rest) {
  return enc === 'base64url' ? toString.call(this, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : toString.call(this, enc, ...rest);
};
Base.from = function (v, enc, ...rest) {
  return enc === 'base64url' ? from.call(Base, v.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : from.call(Base, v, enc, ...rest);
};
export const Buffer = Base;
const bytes = (v) => (typeof v === 'string' ? Base.from(v, 'utf8') : new Uint8Array(v));
const join = (parts) => Base.concat(parts.map((p) => Base.from(p)));

export const randomBytes = (n) => Base.from(crypto.getRandomValues(new Uint8Array(n)));
export function randomInt(min, max) {
  if (max === undefined) [min, max] = [0, min];
  const range = max - min, limit = Math.floor(2 ** 32 / range) * range;
  let v;
  do v = crypto.getRandomValues(new Uint32Array(1))[0]; while (v >= limit);
  return min + (v % range);
}
const digest = (run) => {
  const parts = [];
  const h = { update: (d) => { parts.push(bytes(d)); return h; }, digest: (enc) => { const out = Base.from(run(join(parts))); return enc ? out.toString(enc) : out; } };
  return h;
};
export const createHash = () => digest((d) => sha256(d));
export const createHmac = (_name, key) => digest((d) => hmac(sha256, bytes(key), d));
export function createCipheriv(_name, key, iv) {
  let aad, tag; const parts = [];
  const c = {
    setAAD: (a) => { aad = bytes(a); return c; },
    update: (d) => { parts.push(bytes(d)); return Base.alloc(0); },
    final: () => { const out = Base.from(gcm(bytes(key), bytes(iv), aad).encrypt(join(parts))); tag = out.subarray(-16); return out.subarray(0, -16); },
    getAuthTag: () => tag,
  };
  return c;
}
export function createDecipheriv(_name, key, iv) {
  let aad, tag; const parts = [];
  const d = {
    setAAD: (a) => { aad = bytes(a); return d; },
    setAuthTag: (t) => { tag = bytes(t); return d; },
    update: (v) => { parts.push(bytes(v)); return Base.alloc(0); },
    final: () => Base.from(gcm(bytes(key), bytes(iv), aad).decrypt(join([...parts, tag]))),
  };
  return d;
}
export function scrypt(pass, salt, len, done) {
  scryptAsync(bytes(pass), bytes(salt), { N: 16384, r: 8, p: 1, dkLen: len }).then((k) => done(null, Base.from(k)), done);
}
export function timingSafeEqual(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
