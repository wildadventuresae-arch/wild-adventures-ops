// Réponse manuelle depuis la messagerie de l'appli (l'équipe reprend la main).
// Aussi : simulateur de l'agent IA ({ sim: true }) et mesure des délais ({ probe: true }) — rien n'est envoyé sur WhatsApp.
import { readJson, send, fail, makeDeps, requireStaff } from './_lib/http.js';
import { sendManual, simulate } from './_lib/agent.js';

const MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6'];

// Temps d'un aller-retour vers chaque service, vu depuis la fonction (choix de la région, diagnostic de lenteur).
async function probe(d) {
  const time = async (fn) => { const t = Date.now(); try { await fn(); return Date.now() - t; } catch { return -1; } };
  const out = { region: process.env.VERCEL_REGION || '' };
  out.db = [await time(() => d.db.get('doc', 'config')), await time(() => d.db.get('doc', 'config')), await time(() => d.db.get('doc', 'config'))];
  const v = process.env.WA_API_VERSION || 'v21.0';
  const meta = () => fetch(`https://graph.facebook.com/${v}/${process.env.WA_PHONE_NUMBER_ID}?fields=id`, { headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN } }).then((r) => r.text());
  out.meta = [await time(meta), await time(meta)];
  if (d.claude) { const p = async () => { const r = await d.claude.ping(); out.model = r.model; }; out.ia = [await time(p), await time(p)]; }
  return out;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  try {
    const d = makeDeps();
    const body = await readJson(req);
    if (body.sim || body.probe) {
      const user = await requireStaff(req, d.db, ['owner', 'manager']);
      if (body.probe) return send(res, 200, await probe(d));
      if (!d.claude) return send(res, 400, { error: 'Agent IA non branché (ANTHROPIC_API_KEY manquante)' });
      if (!String(body.text || '').trim()) return send(res, 400, { error: 'text requis' });
      const opt = {};
      if (user.role === 'owner') { // réglages d'essai, pour comparer vitesse et qualité
        if (MODELS.includes(body.model)) opt.model = body.model;
        if (['low', 'medium', 'high'].includes(body.effort)) opt.effort = body.effort;
        if (['off', 'adaptive'].includes(body.think)) opt.think = body.think;
      }
      return send(res, 200, await simulate(body, d, opt));
    }
    const user = await requireStaff(req, d.db);
    if (!d.wa) return send(res, 400, { error: 'WhatsApp non configuré' });
    const { phone, text } = body;
    if (!phone || !text) return send(res, 400, { error: 'phone et text requis' });
    return send(res, 200, await sendManual(phone, text, user.name, d));
  } catch (e) { return fail(res, e); }
}
