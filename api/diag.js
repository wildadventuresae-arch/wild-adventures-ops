// Diagnostic des connexions (direction) : Google Agenda et WhatsApp, avec le message d'erreur exact.
// Vérifie aussi que le compte WhatsApp est abonné à l'app (sinon Meta n'envoie aucun message entrant) et s'abonne au besoin.
import { send, fail, requireStaff } from './_lib/http.js';
import { makeDb } from './_lib/db.js';
import { lazyCalendar } from './_lib/calendar.js';
import { findWabaId } from './_lib/templates.js';
import { makeClaude } from './_lib/claude.js';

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
    // Réception des messages : l'app doit être abonnée au compte WhatsApp Business (subscribed_apps).
    try {
      const v = process.env.WA_API_VERSION || 'v21.0';
      const H = { Authorization: 'Bearer ' + process.env.WA_TOKEN };
      const waba = await findWabaId();
      const g = await (await fetch(`https://graph.facebook.com/${v}/${waba}/subscribed_apps`, { headers: H })).json();
      const apps = (g.data || []).map((x) => (x.whatsapp_business_api_data?.id || x.id) + (x.override_callback_uri ? ' (override: ' + x.override_callback_uri + ')' : '')).filter(Boolean);
      let subscribed = apps.length > 0;
      let action = 'déjà abonnée';
      if (!subscribed) {
        const s = await (await fetch(`https://graph.facebook.com/${v}/${waba}/subscribed_apps`, { method: 'POST', headers: H })).json();
        subscribed = !!s.success;
        action = s.success ? 'abonnement effectué à l’instant' : 'échec : ' + (s.error?.message || JSON.stringify(s));
      }
      out.webhook = { ok: subscribed, waba, action, apps };
    } catch (e) { out.webhook = { ok: false, error: e.message }; }
    // Configuration du webhook au niveau de l'app (URL de rappel + champs) : lisible avec le jeton d'app id|secret.
    try {
      const v = process.env.WA_API_VERSION || 'v21.0';
      const appId = process.env.WA_APP_ID || '1683131176536441';
      const t = appId + '|' + process.env.WA_APP_SECRET;
      const j = await (await fetch(`https://graph.facebook.com/${v}/${appId}/subscriptions?access_token=${encodeURIComponent(t)}`)).json();
      if (j.error) throw new Error(j.error.message);
      const wa = (j.data || []).find((x) => x.object === 'whatsapp_business_account');
      out.callback = wa
        ? { ok: !!wa.active, url: wa.callback_url, fields: (wa.fields || []).map((f) => f.name || f), active: wa.active }
        : { ok: false, error: 'aucun webhook whatsapp_business_account configuré sur l’app' };
    } catch (e) { out.callback = { ok: false, error: e.message }; }
    // État du numéro côté Cloud API : statut, type de plateforme (coexistence) et override de webhook éventuel.
    try {
      const v = process.env.WA_API_VERSION || 'v21.0';
      const H = { Authorization: 'Bearer ' + process.env.WA_TOKEN };
      const p = await (await fetch(`https://graph.facebook.com/${v}/${process.env.WA_PHONE_NUMBER_ID}?fields=display_phone_number,status,platform_type,webhook_configuration,code_verification_status`, { headers: H })).json();
      out.telephone = p.error ? { ok: false, error: p.error.message } : { ok: true, status: p.status, plateforme: p.platform_type, verification: p.code_verification_status, webhook: p.webhook_configuration || null };
    } catch (e) { out.telephone = { ok: false, error: e.message }; }
    // Agent IA : un vrai appel minimal (une clé présente ne prouve pas que les réponses partent).
    try { out.ia = await makeClaude().ping(); } catch (e) { out.ia = { ok: false, error: e.message }; }
    try { const le = await db.getSecret('wa_last_error'); out.derniereErreurIA = le ? JSON.parse(le) : null; } catch { /* rien */ }
    // Dernier événement reçu par le webhook (preuve que Meta livre, ou pas).
    try { const last = await db.getSecret('wa_last_event'); out.dernierEvenement = last ? JSON.parse(last) : 'aucun événement reçu depuis la mise en place de la trace'; } catch (e) { out.dernierEvenement = { error: e.message }; }
    // Dernier message illisible ou ignoré (premier message d'un numéro, type non géré…).
    try { const odd = await db.getSecret('wa_last_odd'); out.dernierInhabituel = odd ? JSON.parse(odd) : null; } catch { /* rien */ }
    return send(res, 200, out);
  } catch (e) { return fail(res, e); }
}
