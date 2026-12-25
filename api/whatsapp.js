// Webhook WhatsApp (Meta) : vérification (GET) et réception des messages (POST).
import { readRaw, send, makeDeps } from './_lib/http.js';
import { verifySignature, parseWebhook } from './_lib/whatsapp.js';
import { handleIncoming, markHumanFromEcho, updateStatus, markAiError } from './_lib/agent.js';

export default async function handler(req, res) {
  if (req.method === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    if (q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === process.env.WA_VERIFY_TOKEN) {
      res.statusCode = 200; return res.end(q.get('hub.challenge'));
    }
    return send(res, 403, { error: 'verify token invalide' });
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  const rx = Date.now(); // début du traitement : sert à mesurer le délai de réponse de l'agent IA
  const raw = await readRaw(req);
  const d = makeDeps();
  const trace = (x) => d.db.putSecret('wa_last_event', JSON.stringify({ at: new Date().toISOString(), ...x })).catch(() => {});
  if (!verifySignature(raw, req.headers['x-hub-signature-256'], process.env.WA_APP_SECRET)) { await trace({ probleme: 'signature invalide (WA_APP_SECRET ?)' }); return send(res, 401, { error: 'signature' }); }
  let body; try { body = JSON.parse(raw); } catch { await trace({ probleme: 'json invalide' }); return send(res, 400, { error: 'json' }); }
  const { messages, statuses, echoes } = parseWebhook(body);
  // La trace part en parallèle : elle ne doit pas retarder la réponse au client.
  const bg = [trace({ messages: messages.length, echoes: echoes.length, statuses: statuses.length, de: messages[0]?.from || '', texte: String(messages[0]?.text || '').slice(0, 60) })];
  const results = [];
  for (const m of messages) {
    try {
      if (!d.claude || !d.wa) { results.push({ id: m.id, action: 'not_configured' }); continue; }
      results.push({ id: m.id, ...(await handleIncoming({ ...m, rx }, d)) });
    } catch (e) { console.error('handleIncoming', e); results.push({ id: m.id, error: e.message }); bg.push(markAiError(m, e, d).catch(() => {})); }
  }
  for (const e of echoes) { try { await markHumanFromEcho(e, d); } catch (err) { console.error(err); } }
  for (const s of statuses) { try { await updateStatus(s, d); } catch (err) { console.error(err); } }
  await Promise.allSettled(bg);
  return send(res, 200, { ok: true, results });
}
