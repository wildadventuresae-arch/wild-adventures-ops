// Reçoit les réservations du site wildadventures.ae (création, paiement, confirmation, annulation).
// Protégé par le secret partagé WEB_BOOKING_SECRET (en-tête x-ops-secret).
// Avec ?agent=… : portail des agents revendeurs (lien secret par agent, voir agentportal.js).
// (Même fichier pour rester sous la limite de 12 fonctions de l'offre gratuite Vercel.)
import { readJson, send, fail, makeDeps } from './_lib/http.js';
import { checkSecret, handleWebEvent } from './_lib/web.js';
import { agentPortal } from './_lib/agentportal.js';

export default async function handler(req, res) {
  if (/[?&]agent(=|&|$)/.test(req.url || '')) {
    try {
      const d = makeDeps();
      if (req.method === 'POST') d.body = await readJson(req);
      res.setHeader('Cache-Control', 'no-store');
      return send(res, 200, await agentPortal(req, d));
    } catch (e) { return fail(res, e); }
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  if (!checkSecret(req.headers['x-ops-secret'])) return send(res, 403, { error: 'interdit' });
  try {
    return send(res, 200, await handleWebEvent(await readJson(req), makeDeps()));
  } catch (e) { return fail(res, e); }
}
