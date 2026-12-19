import { brand } from './_lib/brand.js';
// Notifications téléphone : clé publique (GET-like via action) et abonnement de l'appareil.
import { readJson, send, fail, requireStaff } from './_lib/http.js';
import { makeDb } from './_lib/db.js';
import { vapidKeys, saveSubscription, notifyAll } from './_lib/push.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  try {
    const db = makeDb();
    const { action, subscription, title, body } = await readJson(req);
    // Une alerte terrain (panne, accident…) peut venir de n'importe quel membre de l'équipe, guides compris.
    if (action === 'alert') {
      await requireStaff(req, db, ['owner', 'manager', 'reception', 'guide', 'mechanic']);
      return send(res, 200, await notifyAll(db, { title: String(title || '🚨 Alerte').slice(0, 80), body: String(body || '').slice(0, 300), url: '/#actions', tag: 'alert-' + Date.now() }));
    }
    const user = await requireStaff(req, db, ['owner', 'manager', 'reception']);
    if (action === 'key') return send(res, 200, { publicKey: (await vapidKeys(db)).publicKey });
    if (action === 'subscribe') {
      if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return send(res, 400, { error: 'abonnement invalide' });
      await saveSubscription(db, subscription, user.name);
      return send(res, 200, { ok: true, ...(await notifyAll(db, { title: brand().name + ' Ops', body: 'Notifications activées sur cet appareil ✅', tag: 'test' })) });
    }
    if (action === 'test') return send(res, 200, await notifyAll(db, { title: brand().name + ' Ops', body: 'Test de notification ✅', tag: 'test' }));
    return send(res, 400, { error: 'action inconnue' });
  } catch (e) { return fail(res, e); }
}
