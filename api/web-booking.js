// Reçoit les réservations du site wildadventures.ae (création, paiement, confirmation, annulation).
// Protégé par le secret partagé WEB_BOOKING_SECRET (en-tête x-ops-secret).
import { readJson, send, fail, makeDeps } from './_lib/http.js';
import { checkSecret, handleWebEvent } from './_lib/web.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  if (!checkSecret(req.headers['x-ops-secret'])) return send(res, 403, { error: 'interdit' });
  try {
    return send(res, 200, await handleWebEvent(await readJson(req), makeDeps()));
  } catch (e) { return fail(res, e); }
}
