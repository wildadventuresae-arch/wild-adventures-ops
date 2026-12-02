// Dépôt de la clé Google (fichier JSON du compte robot) depuis Réglages, par la direction.
// La clé est vérifiée (connexion à l'agenda) puis gardée dans la table « secrets », jamais renvoyée à l'appli.
import { readJson, send, fail, requireStaff } from './_lib/http.js';
import { makeDb } from './_lib/db.js';
import { parseAccount, makeCalendar } from './_lib/calendar.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  try {
    const db = makeDb();
    await requireStaff(req, db, ['owner']);
    const { json } = await readJson(req);
    const sa = parseAccount(json || '');
    if (sa.type && sa.type !== 'service_account') throw Object.assign(new Error("Ce fichier n'est pas une clé de compte de service"), { status: 400 });
    if (!process.env.GOOGLE_CALENDAR_ID) throw Object.assign(new Error('GOOGLE_CALENDAR_ID manquant dans Vercel'), { status: 400 });
    const info = await makeCalendar({ sa, calendarId: process.env.GOOGLE_CALENDAR_ID }).check();
    await db.putSecret('google_service_account', JSON.stringify(sa));
    return send(res, 200, { ok: true, calendar: info.name, robot: sa.client_email });
  } catch (e) { return fail(res, Object.assign(e, { status: e.status || 400 })); }
}
