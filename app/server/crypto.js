import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

/** AES-256-GCM. `context` ties a ciphertext to its place, so it cannot be moved to another row. */
export function encrypt(key, plain, context) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function decrypt(key, blob, context) {
  const b = Buffer.from(blob);
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(context)).setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]);
}

export function makeKeyring(masterB64) {
  const master = Buffer.from(masterB64, 'base64');
  const sub = (label) => createHmac('sha256', master).update(label).digest();
  const wrapKey = sub('wrap'), phoneKey = sub('phone'), otpKey = sub('otp'), qrKey = sub('qr');
  const mac = (k, s) => createHmac('sha256', k).update(s).digest('base64url');
  return {
    newDataKey: (accountId) => encrypt(wrapKey, randomBytes(32), accountId),
    dataKey: (accountId, wrapped) => decrypt(wrapKey, wrapped, accountId),
    phoneHash: (digits) => mac(phoneKey, digits),
    otpHash: (phoneHash, code) => mac(otpKey, phoneHash + '|' + code),
    qrToken: (rid) => mac(qrKey, rid).slice(0, 24),
  };
}

export const sha = (s) => createHash('sha256').update(s).digest('base64url');
export const randomKey = () => randomBytes(32).toString('base64');
export const token = () => randomBytes(32).toString('base64url');
export const newId = (prefix) => prefix + randomBytes(8).toString('hex');
export const newOtp = () => String(randomInt(100000, 1000000));
export const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
export const newInviteCode = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export async function hashPass(pass) {
  const salt = randomBytes(16);
  return salt.toString('base64url') + '.' + (await scrypt(pass, salt, 32)).toString('base64url');
}
export async function checkPass(pass, stored) {
  const [salt, hash] = (stored || 'AAAA.AAAA').split('.');
  const got = (await scrypt(pass, Buffer.from(salt, 'base64url'), 32)).toString('base64url');
  return Boolean(stored) && same(got, hash);
}
