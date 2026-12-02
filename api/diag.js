// Diagnostic des connexions (direction) : Google Agenda et WhatsApp, avec le message d'erreur exact.
import { send, fail, requireStaff } from './_lib/http.js';
import { makeDb } from './_lib/db.js';
import { lazyCalendar } from './_lib/calendar.js';

export default async function handler(req, res) {
  try {
    const db = makeDb();
    await requireStaff(req, db, ['owner', 'manager']);
    const out = {};
    try { const c = lazyCalendar(db); if (!c) throw new Error('GOOGLE_CALENDAR_ID manquant'); out.calendar = { ok: true, ...(await c.check()) }; } catch (e) { out.calendar = { ok: false, error: e.message }; }
    try {
      const v = process.env.WA_API_VERSION || 'v21.0';
      const r = await fetch(`https://graph.facebook.com/${v}/${process.env.WA_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,quality_rating`, { headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN } });
      const j = await r.json();
      out.whatsapp = r.ok ? { ok: true, number: j.display_phone_number, name: j.verified_name, quality: j.quality_rating } : { ok: false, error: j.error?.message || r.status };
    } catch (e) { out.whatsapp = { ok: false, error: e.message }; }
    return send(res, 200, out);
  } catch (e) { return fail(res, e); }
}
