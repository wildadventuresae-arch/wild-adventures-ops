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

await T('simulateur : un drapeau par langue (9 langues) et l\'essai de remise', () => {
  S.sim = null; simOpen();
  const chips = [...document.querySelectorAll('#modal .chip')].map((x) => x.textContent);
  const txt = document.querySelector('#modal').textContent;
  closeModal();
  const want = ['🇬🇧 English', '🇫🇷 Français', '🇦🇪 العربية', '🇷🇺 Русский', '🇩🇪 Deutsch', '🇪🇸 Español', '🇮🇹 Italiano', '🇨🇳 中文', '🇮🇳 हिन्दी'];
  return (want.every((w) => chips.includes(w)) && chips.some((c) => /Remise/.test(c)) && /clique un drapeau/.test(txt)) || chips;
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

await T('activation : bandeau, règles du relais, choix des conversations réservées à l\'équipe, puis « Agent IA actif » ; pause depuis Réglages', () => {
  setRole('owner');
  const demoActive = aiLive(); // en démo, l'agent est montré actif
  CFG.aiOn = true; CFG.aiV = 0; STORE.demo = false; STORE.features = { ...STORE.features, ai: true, whatsapp: true };
  const free = S.waConvs.filter((c) => !c.human);
  const [friend, client1] = free;
  for (let i = 0; i < 12; i++) S.waMsgs.push({ id: 'fr-' + i, phone: friend.id, dir: 'out', text: 'ok frère', by: 'phone', at: new Date().toISOString(), status: 'sent' });
  S.waMsgs.push({ id: 'cl-1', phone: client1.id, dir: 'out', text: 'Hello, Mourad here', by: 'phone', at: new Date().toISOString(), status: 'sent' });
  go('whatsapp');
  const v1 = document.querySelector('#view').textContent;
  const banner = /ne répond pas encore sur le vrai numéro/.test(v1) && /Agent IA en pause/.test(v1) && !aiLive();
  aiActivate();
  const m = document.querySelector('#modal');
  const explained = /jour et nuit/.test(m.textContent) && /15 min sans réponse/.test(m.textContent) && /l'agent prend le relais/.test(m.textContent) && /ne promet jamais de remise/.test(m.textContent);
  const boxes = [...m.querySelectorAll('.aipick input')];
  const bF = boxes.find((i) => i.dataset.conv === friend.id), bC = boxes.find((i) => i.dataset.conv === client1.id);
  const offered = !!bF && !!bC && bF.checked === true && bC.checked === false && boxes[0] === bF; // longue discussion cochée d'office et en tête
  [...m.querySelectorAll('button')].find((b) => b.textContent === 'Activer maintenant').click();
  const kept = friend.human === true && !client1.human;
  const v2 = document.querySelector('#view').textContent;
  const active = aiLive() && CFG.aiV === 2 && /Agent IA actif/.test(v2) && !/ne répond pas encore/.test(v2) && exportConfig().CFG.aiV === 2;
  go('settings');
  const box = [...document.querySelectorAll('#view .cbox')].find((l) => /L'agent IA répond aux messages/.test(l.textContent)).querySelector('input');
  const checked = box.checked;
  box.checked = false; box.onchange();
  const paused = !aiLive() && CFG.aiOn === false && CFG.aiV === 2;
  // recocher ouvre la confirmation, sans activer tout seul
  const box2 = [...document.querySelectorAll('#view .cbox')].find((l) => /L'agent IA répond aux messages/.test(l.textContent)).querySelector('input');
  box2.checked = true; box2.onchange();
  const asks = !aiLive() && /Activer l'agent IA sur le vrai numéro/.test(document.querySelector('#modal').textContent);
  closeModal();
  CFG.aiOn = true; CFG.aiV = 0;
  STORE.demo = true; setRole('manager'); STORE.demo = false; go('whatsapp');
  const mgr = /Tester/.test(document.querySelector('#view .al')?.textContent || '') && !/Activer/.test(document.querySelector('#view .al')?.textContent || '');
  STORE.demo = true; setRole('owner'); CFG.aiOn = true; CFG.aiV = 2; friend.human = false;
  S.waMsgs = S.waMsgs.filter((x) => !/^(fr|cl)-/.test(x.id));
  return (demoActive && banner && explained && offered && kept && active && checked && paused && asks && mgr) || { demoActive, banner, explained, offered, kept, active, checked, paused, asks, mgr };
});

await T('relais : l\'équipe a la main, client en attente et heure du relais affichés ; boutons ; réglages', () => {
  setRole('owner'); CFG.aiOn = true; CFG.aiV = 2; CFG.aiRelayMin = 15; CFG.aiPauseH = 6;
  const c = S.waConvs.find((x) => !x.human);
  const now = Date.now();
  c.human = false; c.humanUntil = new Date(now + 5 * 3600e3).toISOString(); c.waitSince = new Date(now - 4 * 60e3).toISOString(); c.lang = 'ru';
  go('whatsapp'); waOpen(c.id);
  const view = document.querySelector('#view');
  const t = view.textContent;
  const due = isoHM(new Date(now + 11 * 60e3).toISOString());
  const note = /L'équipe a la main jusqu'à/.test(t) && /Si le client reste 15 min sans réponse, l'agent IA prend le relais/.test(t) && t.includes('relais à ' + due);
  const badge = [...view.querySelectorAll('.wac.on .pill')].some((p) => p.textContent.includes('⏳ relais ' + due)) && !!view.querySelector('.wac.on .walang') && /russe/.test(view.querySelector('.wathread small').textContent);
  const btns = [...view.querySelectorAll('.wathread .acts button')].map((b) => b.textContent);
  const buttons = btns.includes('Rendre la main à l\'agent IA') && btns.includes('Garder la main (jamais l\'agent)');
  waHuman(c.id, true);
  const perm = c.human === true && c.waitSince === null && /l'agent IA n'y répond jamais/.test(document.querySelector('#view').textContent) && [...document.querySelectorAll('#view .wac.on .pill')].some((p) => p.textContent === 'Équipe seule');
  waHuman(c.id, false);
  const back = c.human === false && c.humanUntil === null && !/a la main/.test(document.querySelector('#view .wathread').textContent);
  // relais réglé sur « jamais »
  c.humanUntil = new Date(now + 5 * 3600e3).toISOString(); c.waitSince = new Date(now - 4 * 60e3).toISOString(); CFG.aiRelayMin = 0; render();
  const never = /L'agent IA ne répond pas pendant ce temps/.test(document.querySelector('#view').textContent) && ![...document.querySelectorAll('#view .wac.on .pill')].some((p) => /relais/.test(p.textContent));
  // message de relais dans le fil
  CFG.aiRelayMin = 15; c.humanUntil = null; c.waitSince = null;
  S.waMsgs.push({ id: 'relay-1', phone: c.id, dir: 'out', text: 'Sorry for the wait!', by: 'ai', at: new Date().toISOString(), status: 'sent', relay: true });
  render();
  const bub = /Agent IA · .*relais \(équipe sans réponse\)/.test(document.querySelector('#wamsgs').textContent);
  S.waMsgs = S.waMsgs.filter((x) => x.id !== 'relay-1');
  // réglages
  go('settings');
  const sel = [...document.querySelectorAll('#view select')].find((x) => [...x.options].some((o) => /Jamais/.test(o.textContent)));
  if (!sel) return 'réglage du relais absent';
  const def = sel.value === '15';
  sel.value = '5'; sel.onchange();
  const saved = CFG.aiRelayMin === 5 && relayMin() === 5 && exportConfig().CFG.aiRelayMin === 5;
  CFG.aiRelayMin = 15;
  const sql = relaySql();
  const sqlOk = sql.includes(location.origin + '/api/cron-feedback?job=wa') && /cron\.schedule\('agent-ia-relais', '\* \* \* \* \*'/.test(sql) && /x-tick-key/.test(sql) && /gen_random_uuid/.test(sql) && !/Bearer/.test(sql);
  return (note && badge && buttons && perm && back && never && bub && def && saved && sqlOk) || { note, badge, buttons, perm, back, never, bub, def, saved, sqlOk, btns };
});

await T('catalogue : tarifs 30 min, 45 min, 1 h, 1 h 30 et 2 h dans la fiche du modèle, dans Réglages et dans le booking', async () => {
  STORE.demo = true; setRole('owner'); closeModal();
  const before = JSON.stringify(ACT.KTM.p);
  modelModal('KTM');
  const fields = [30, 45, 60, 90, 120].every((d) => !!document.querySelector('#mdp' + d));
  document.querySelector('#mdp30').value = '275'; document.querySelector('#mdp60').value = '500'; document.querySelector('#mdp90').value = '750'; document.querySelector('#mdp120').value = '800';
  modelSave('KTM');
  const saved = JSON.stringify(ACT.KTM.p) === JSON.stringify({ 30: 275, 60: 500, 90: 750, 120: 800 });
  const log = /Tarif 1 h 30 : — → /.test((ACT.KTM.log || []).slice(-1)[0]?.x || '');
  const row = /1 h 30 /.test(document.querySelector('#modal').textContent); // ligne du catalogue des modèles
  closeModal(); go('settings');
  const html = document.querySelector('#view').innerHTML;
  const set = html.includes('>1H30<') && !html.includes('>45M<'); // 45 min seulement pour un modèle qui a ce tarif
  ACT.KTM.p[45] = 400; render();
  const set45 = document.querySelector('#view').innerHTML.includes('>45M<');
  delete ACT.KTM.p[45];
  setModelPrice('KTM', 90, '760');
  const quick = priceOf('KTM', 90) === 760; setModelPrice('KTM', 90, '750');
  // booking : 1 h 30 dans la liste des durées, prix du catalogue repris
  newBooking(); const opts = [...document.querySelectorAll('select[aria-label="Durée"] option')].map((o) => o.textContent);
  const list = opts.join('|') === '30 min|1 heure|1 h 30|2 heures|Durée personnalisée…';
  fDur('90'); const dur = S.F.dur === 90 && priceOf('KTM', S.F.dur) === 750;
  go('today');
  ACT.KTM.p = JSON.parse(before); ACT.KTM.log.pop();
  return (fields && saved && log && row && set && set45 && quick && list && dur) || { fields, saved, log, row, set, set45, quick, list, dur, opts };
});

await T('WhatsApp : « Faire répondre l\'agent IA » quand le client attend ; message illisible affiché tel quel', async () => {
  STORE.demo = true; setRole('owner'); CFG.aiOn = true; CFG.aiV = 2;
  const id = '966500001111';
  S.waConvs = S.waConvs.filter((c) => c.id !== id); S.waMsgs = S.waMsgs.filter((m) => m.phone !== id);
  S.waConvs.push({ id, phone: '+' + id, role: 'client', name: 'Saud', agentId: '', stage: 'idle', draftId: null, human: false, needsHuman: false, unread: 1, lang: 'en', history: [], lastAt: new Date().toISOString(), lastText: '🔒 Message non lisible dans l’appli (à lire sur le téléphone)' });
  S.waMsgs.push({ id: 'u1', phone: id, dir: 'in', by: 'contact', text: '🔒 Message non lisible dans l’appli (à lire sur le téléphone)', at: new Date().toISOString() });
  STORE.demo = false; STORE.features = { ...(STORE.features || {}), whatsapp: true, ai: true };
  const calls = []; let flushed = 0; const flush0 = STORE.flush; STORE.flush = async () => { flushed++; };
  STORE.api = async (path, body) => { calls.push({ path, body }); return { due: 1, done: 1, results: [{ id, action: 'question' }] }; };
  go('whatsapp'); waOpen(id);
  const v = document.querySelector('#view');
  const shown = v.textContent.includes('Message non lisible dans l’appli');
  const btn = [...v.querySelectorAll('.wathread button')].find((b) => b.textContent.trim() === 'Faire répondre l\'agent IA');
  await waAskAi(id);
  const asked = calls.length === 1 && calls[0].path === '/api/cron-feedback?job=wa' && calls[0].body.only === id && flushed === 1;
  const said = /Réponse de l'agent IA envoyée/.test(document.querySelector('#toast')?.textContent || document.body.textContent);
  // le dernier message vient de l'équipe : plus de bouton ; réception : bouton aussi ; guide : jamais
  S.waMsgs.push({ id: 'u2', phone: id, dir: 'out', by: 'ai', text: 'Hello', at: new Date(Date.now() + 1000).toISOString() }); render();
  const gone = ![...document.querySelectorAll('.wathread button')].some((b) => b.textContent.trim() === 'Faire répondre l\'agent IA');
  STORE.flush = flush0; STORE.demo = true;
  S.waConvs = S.waConvs.filter((c) => c.id !== id); S.waMsgs = S.waMsgs.filter((m) => m.phone !== id); S.waSel = null; render();
  return (shown && !!btn && asked && said && gone) || { shown, btn: !!btn, asked, said, gone, calls };
});

await T('promo matin et nuit : réglage, prix réduit dans le booking selon l\'heure, plein tarif en journée, prix spécial conservé', async () => {
  STORE.demo = true; setRole('owner'); closeModal(); go('settings');
  const inp = [...document.querySelectorAll('#view .row')].find((r) => r.textContent.includes('Promo matin et nuit'))?.querySelector('input');
  if (!inp) return 'réglage absent';
  inp.value = '20'; inp.onchange();
  const full = priceOf('KTM', 60);
  newBooking(); S.F.time = '08:00';
  S.F.lines = [{ m: 'KTM', qty: 1, unit: rateOf('KTM', 60, '08:00'), custom: false }]; fHard();
  const promoTxt = document.querySelector('#view').textContent.includes('Promo −20 %');
  const morning = +S.F.lines[0].unit === full * 0.8;
  const t = document.querySelector('#view input[type="time"]'); t.value = '15:00'; t.onchange();
  const day = +S.F.lines[0].unit === full && !document.querySelector('#view').textContent.includes('Promo −20 %');
  const t2 = document.querySelector('#view input[type="time"]'); t2.value = '21:30'; t2.onchange();
  const night = +S.F.lines[0].unit === full * 0.8;
  fUnit(0, '300'); const t3 = document.querySelector('#view input[type="time"]'); t3.value = '15:00'; t3.onchange();
  const special = +S.F.lines[0].unit === 300 && S.F.lines[0].custom;
  go('today'); CFG.promoPct = 0;
  return (promoTxt && morning && day && night && special) || { promoTxt, morning, day, night, special, unit: S.F?.lines?.[0]?.unit };
});

for (const r of res) console.log(r.join(' · '));
console.log('erreurs JS :', errs.length ? errs : 'aucune');
console.log(res.filter((r) => r[0] !== 'OK ').length ? 'ÉCHECS' : 'TOUT OK');
await br.close();
