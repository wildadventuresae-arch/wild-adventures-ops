// Fin de la connexion « coexistence » : après le scan du QR (Embedded Signup),
// enregistre le numéro sur le Cloud API (register + PIN) et vérifie son statut.
// Le PIN est créé une fois et gardé dans la table secrets (clé wa_pin).
import { send, fail } from './_lib/http.js';
import { makeDb } from './_lib/db.js';

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
    const chunks = []; for await (const c of req) chunks.push(c);
    let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* vide */ }
    const phoneId = String(body.phone_number_id || process.env.WA_PHONE_NUMBER_ID || '');
    if (!phoneId || (process.env.WA_PHONE_NUMBER_ID && phoneId !== process.env.WA_PHONE_NUMBER_ID)) {
      return send(res, 400, { ok: false, error: 'numéro inattendu : ' + phoneId });
    }
    const db = makeDb();
    const v = process.env.WA_API_VERSION || 'v21.0';
    const H = { Authorization: 'Bearer ' + process.env.WA_TOKEN, 'Content-Type': 'application/json' };
    const st = async () => (await fetch(`https://graph.facebook.com/${v}/${phoneId}?fields=status,platform_type,code_verification_status`, { headers: H })).json();

    let p = await st();
    if (p.status === 'CONNECTED') return send(res, 200, { ok: true, status: p.status, platform: p.platform_type, action: 'déjà connecté' });

    let pin = body.pin ? String(body.pin).replace(/\D/g, '').slice(0, 6) : await db.getSecret('wa_pin');
    if (!pin) { pin = String(Math.floor(100000 + Math.random() * 900000)); await db.putSecret('wa_pin', pin); }
    else if (body.pin) await db.putSecret('wa_pin', pin);

    const r = await fetch(`https://graph.facebook.com/${v}/${phoneId}/register`, { method: 'POST', headers: H, body: JSON.stringify({ messaging_product: 'whatsapp', pin }) });
    const j = await r.json();
    p = await st();
    if (j.success || p.status === 'CONNECTED') return send(res, 200, { ok: true, status: p.status, platform: p.platform_type, action: 'enregistré' });
    return send(res, 200, { ok: false, status: p.status, platform: p.platform_type, error: j.error?.message || JSON.stringify(j), hint: j.error?.message?.toLowerCase?.().includes('pin') ? 'Le numéro a déjà un code de vérification en deux étapes : renvoie avec {"pin":"le code à 6 chiffres du téléphone"}' : undefined });
  } catch (e) { return fail(res, e); }
}
