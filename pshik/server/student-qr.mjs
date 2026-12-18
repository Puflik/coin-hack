import { randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { fail } from './management-db.mjs';

// Restarting the local server invalidates outstanding codes and pickup confirmations.
const key = randomBytes(32);

async function sign(audience, wallet, seconds, claims = {}) {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const token = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' })
    .setSubject(wallet).setAudience(audience).setExpirationTime(exp).sign(key);
  return { token, expires_at: new Date(exp * 1000).toISOString() };
}

async function verify(token, audience) {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['HS256'], audience, requiredClaims: ['sub', 'exp'],
    });
    return payload;
  } catch {
    fail(422, 'invalid_qr', 'Код недействителен или истёк. Отсканируйте свежий QR студента.');
  }
}

export const studentQr = (wallet) => sign('student-qr', wallet, 60);
export const qrOwner = async (token) => (await verify(token, 'student-qr')).sub;
export const pickupProof = (wallet, admin, order) => sign('pickup', wallet, 300, { admin, order });

export async function pickupOwner(token, admin, order) {
  const payload = await verify(token, 'pickup');
  if (payload.admin !== admin || payload.order !== order) fail(403, 'invalid_pickup', 'Повторите сканирование для этого заказа');
  return payload.sub;
}
