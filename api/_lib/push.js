// Notifications sur le téléphone (Web Push, RFC 8291 + VAPID), sans dépendance.
// Les clés VAPID sont créées automatiquement au premier usage et gardées dans la table « secrets ».
import crypto from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// Clé publique brute (65 octets, format non compressé) à partir d'un JWK P-256
const rawPublic = (jwk) => Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]);

export async function vapidKeys(db) {
  const saved = await db.getSecret('vapid');
  if (saved) { const jwk = JSON.parse(saved); return { jwk, publicKey: b64u(rawPublic(jwk)) }; }
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  await db.putSecret('vapid', JSON.stringify(jwk));
  return { jwk, publicKey: b64u(rawPublic(jwk)) };
}

function vapidHeader(endpoint, jwk, subject = 'mailto:wildadventures.ae@gmail.com') {
  const aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const key = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${b64u(rawPublic(jwk))}`;
}

// Chiffrement aes128gcm du message pour un abonnement { endpoint, keys: { p256dh, auth } }
export function encrypt(sub, payload, { salt = crypto.randomBytes(16), ecdh = null } = {}) {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  if (!ecdh) { ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); }
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

/** Envoie une notification à tous les appareils abonnés. Les abonnements expirés sont supprimés. */
export async function notifyAll(db, { title, body, url = '/', tag }, { fetchImpl = fetch } = {}) {
  const subs = (await db.listSecrets('push:')).map((r) => ({ name: r.name, ...JSON.parse(r.value) }));
  if (!subs.length) return { sent: 0 };
  const { jwk } = await vapidKeys(db);
  const payload = JSON.stringify({ title, body, url, tag });
  let sent = 0;
  for (const s of subs) {
    try {
      const r = await fetchImpl(s.endpoint, {
        method: 'POST',
        headers: { Authorization: vapidHeader(s.endpoint, jwk), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
        body: encrypt(s, payload),
      });
      if (r.status === 404 || r.status === 410) await db.delSecret(s.name);
      else if (r.ok) sent++;
    } catch (e) { console.error('push:', e.message); }
  }
  return { sent };
}

export const subId = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

export async function saveSubscription(db, sub, user) {
  const id = subId(sub.endpoint);
  await db.putSecret('push:' + id, JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys, user, at: new Date().toISOString() }));
  return id;
}
