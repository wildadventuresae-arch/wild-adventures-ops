// Tests UI de l'agent IA (mode démo, API simulée) : node scripts/ui-test-agent.mjs [port]
import { createRequire } from 'module';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const port = process.argv[2] || 3000;
const br = await chromium.launch();
const pg = await br.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
await pg.goto(`http://localhost:${port}/`, { waitUntil: 'domcontentloaded' });
await pg.waitForTimeout(1500);
const res = [];
const T = async (name, fn) => { try { const r = await pg.evaluate(fn); res.push([r === true ? 'OK ' : 'KO ', name, r === true ? '' : JSON.stringify(r)]); } catch (e) { res.push(['ERR', name, e.message.slice(0, 300)]); } };

await T('WhatsApp : bouton « Tester l\'agent IA » pour Direction et Manager, pas pour la réception', () => {
  setRole('owner'); go('whatsapp');
  const o = document.querySelector('#view').innerHTML.includes('Tester l\'agent IA');
  setRole('manager'); go('whatsapp');
  const m = document.querySelector('#view').innerHTML.includes('Tester l\'agent IA');
  setRole('reception'); go('whatsapp');
  const r = document.querySelector('#view').innerHTML.includes('Tester l\'agent IA');
  setRole('owner');
  return o && m && !r;
});

await T('simulateur : mode démo, message clair sans appel réseau', async () => {
  S.sim = null; simOpen();
  await simSend('Hello');
  const t = document.querySelector('#simmsgs').textContent;
  simReset();
  return /Mode démo/.test(t) && /Hello/.test(t);
});

await T('simulateur : réponse, langue, vitesse, prix vérifiés et booking préparé', async () => {
  const calls = [];
  STORE.demo = false;
  STORE.api = async (path, body) => {
    calls.push({ path, body: JSON.parse(JSON.stringify(body)) });
    if (calls.length === 1) return { reply: 'C\'est noté Karim : 3 × 1,800 AED = 5,400 AED. L\'équipe confirme très vite.', language: 'fr', intent: 'new_booking', needs_human: false, missing: ['time'], guard: { ok: true, bad: [], passes: 1 }, draft: { items: { MR4: 3 }, dur: 60, client: 'Karim', date: TODAY }, summary: { label: 'Maverick R 4p ×3', dur: 60, date: TODAY, time: '', client: 'Karim', total: 5400, options: [] }, ms: { total: 1340, ai: 1100, db: 40 }, model: 'claude-haiku-5-5', live: false };
    return { reply: '', blocked: 'It is 275 AED', language: 'en', intent: 'question', needs_human: true, missing: [], guard: { ok: false, bad: [275], passes: 2 }, draft: calls[0] && null, summary: null, ms: { total: 2900, ai: 2500, db: 30 }, model: 'claude-haiku-5-5', live: false };
  };
  S.sim = null; simOpen();
  document.querySelector('#simText').value = '3 Maverick R 4 places demain, je m\'appelle Karim';
  await simSend();
  const t1 = document.querySelector('#modal').textContent;
  const a = /5,400 AED/.test(t1) && /français/.test(t1) && /1,3 s/.test(t1) && /prix vérifiés/.test(t1) && /Booking préparé/.test(t1) && /Maverick R 4p ×3/.test(t1) && /Il manque : l'heure/.test(t1) && /ne répond pas encore sur le vrai numéro/.test(t1);
  await simSend('KTM 30 min?');
  const t2 = document.querySelector('#modal').textContent;
  const b = /réponse retenue : montant hors catalogue \(275 AED\)/.test(t2) && /transmis à l'équipe/.test(t2) && /It is 275 AED/.test(t2);
  const sent = calls[1].body;
  const c = sent.sim === true && sent.history.length === 2 && sent.history[0].r === 'user' && sent.history[1].r === 'assistant' && sent.draft && sent.draft.client === 'Karim';
  simReset();
  const d = S.sim.log.length === 0 && S.sim.hist.length === 0;
  closeModal(); STORE.demo = true;
  return (a && b && c && d) || { a, b, c, d, t1: t1.slice(-400), t2: t2.slice(-300) };
});

await T('simulateur : essais rapides dans plusieurs langues', () => {
  S.sim = null; simOpen();
  const chips = [...document.querySelectorAll('#modal .chip')].map((x) => x.textContent);
  closeModal();
  return chips.length >= 5 && chips.some((c) => /Сафари/.test(c)) && chips.some((c) => /كواد/.test(c)) && chips.some((c) => /Remise/.test(c));
});

await T('messagerie : délai de réponse affiché sur les messages de l\'agent IA', () => {
  setRole('owner');
  const c = S.waConvs[0];
  S.waMsgs.push({ id: 'sim-ms', phone: c.id, dir: 'out', text: 'Hello! 1,800 AED per hour.', by: 'ai', at: new Date().toISOString(), status: 'delivered', ms: 1420 });
  go('whatsapp'); waOpen(c.id);
  const t = document.querySelector('#wamsgs').textContent;
  S.waMsgs = S.waMsgs.filter((m) => m.id !== 'sim-ms');
  return /Agent IA/.test(t) && /⚡ 1,4 s/.test(t);
});

await T('Réglages : informations pour l\'agent et durée de la pause enregistrées', () => {
  setRole('owner'); go('settings');
  const v = document.querySelector('#view');
  const ta = [...v.querySelectorAll('textarea')].find((x) => /horaires des sorties/.test(x.placeholder));
  const sel = [...v.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.textContent === '24 h'));
  if (!ta || !sel) return 'champs absents';
  ta.value = 'Rendez-vous : station ADNOC Al Badayer.'; ta.onchange();
  const sel2 = [...document.querySelector('#view').querySelectorAll('select')].find((x) => [...x.options].some((o) => o.textContent === '24 h'));
  sel2.value = '2'; sel2.onchange();
  const ok = CFG.aiInfo === 'Rendez-vous : station ADNOC Al Badayer.' && CFG.aiPauseH === 2 && exportConfig().CFG.aiInfo === CFG.aiInfo;
  CFG.aiInfo = ''; CFG.aiPauseH = 6;
  return ok;
});

for (const r of res) console.log(r.join(' · '));
console.log('erreurs JS :', errs.length ? errs : 'aucune');
console.log(res.filter((r) => r[0] !== 'OK ').length ? 'ÉCHECS' : 'TOUT OK');
await br.close();
