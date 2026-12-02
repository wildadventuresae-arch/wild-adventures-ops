// Création et suivi des modèles WhatsApp depuis Réglages (direction et managers).
import { readJson, send, fail, makeDeps, requireStaff } from './_lib/http.js';
import { createTemplates, listTemplates } from './_lib/templates.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'méthode' });
  try {
    const d = makeDeps();
    await requireStaff(req, d.db, ['owner', 'manager']);
    if (!process.env.WA_TOKEN) return send(res, 400, { error: 'WhatsApp non configuré' });
    const { action } = await readJson(req);
    if (action === 'create') return send(res, 200, { results: await createTemplates() });
    return send(res, 200, { templates: await listTemplates() });
  } catch (e) { return fail(res, e); }
}
