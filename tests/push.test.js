import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { memDb } from '../api/_lib/db.js';
import { encrypt, notifyAll, saveSubscription, vapidKeys } from '../api/_lib/push.js';

const b64u = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();

// Côté téléphone : déchiffrement RFC 8291 pour vérifier le message
function decrypt(body, ua, authSecret) {
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const uaPublic = ua.getPublicKey();
  const shared = ua.computeSecret(asPublic);
  const ikm = hmac(hmac(authSecret, shared), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const dec = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  dec.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([dec.update(ct.subarray(0, ct.length - 16)), dec.final()]);
  return pt.subarray(0, pt.length - 1).toString();
}

test('notification : chiffrée pour le téléphone, signée VAPID, abonnement expiré supprimé', async () => {
  const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
  assert.equal(decrypt(encrypt(sub, 'bonjour'), ua, auth), 'bonjour');

  const db = memDb();
  await saveSubscription(db, sub, 'Mourad');
  await saveSubscription(db, { ...sub, endpoint: 'https://fcm.googleapis.com/gone' }, 'Mourad');
  const { publicKey } = await vapidKeys(db);
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, o }); return { ok: !url.includes('gone'), status: url.includes('gone') ? 410 : 201 }; };
  const r = await notifyAll(db, { title: 'Nouvelle réservation du site', body: 'Ivan · KTM' }, { fetchImpl });
  assert.equal(r.sent, 1);
  const apple = calls.find((c) => c.url.includes('apple'));
  assert.match(apple.o.headers.Authorization, new RegExp('^vapid t=.+, k=' + publicKey + '$'));
  assert.equal(JSON.parse(decrypt(apple.o.body, ua, auth)).title, 'Nouvelle réservation du site');
  assert.equal((await db.listSecrets('push:')).length, 1);
});
