// Tests fonctionnels du cahier de modifications du 06/12/2026 (mode démo, Playwright/Chromium).
// Lancement : node scripts/ui-test-dec06.mjs  (Playwright + Chromium requis)
// Deux appareils simulés : Mac (1440×900) et iPhone (390×844, tactile). Safari/WebKit n'est pas couvert ici.
// La « persistance après rechargement » est vérifiée en repassant les données par le même code que la base :
// collections() → JSON (ce qui part dans Supabase) → applyRows() (ce que l'appli relit au démarrage).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }

const srv = spawn('node', ['scripts/dev-server.js'], { cwd: new URL('..', import.meta.url).pathname, stdio: 'pipe' });
await new Promise((res) => { srv.stdout.on('data', (d) => { if (/http|listen|port/i.test(String(d))) res(); }); setTimeout(res, 2500); });
const browser = await chromium.launch();
const out = [];
let pass = 0, fail = 0;

for (const dev of [
  { name: 'Mac', viewport: { width: 1440, height: 900 } },
  { name: 'iPhone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
]) {
  const ctx = await browser.newContext(dev);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); }); // ressources externes (polices/CDN) bloquées par le bac à sable
  await page.goto('http://127.0.0.1:3000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => { try { return typeof S !== 'undefined' && document.querySelector('#view').innerHTML.length > 100; } catch { return false; } });
  await page.evaluate(() => {
    S.role = 'owner';
    window.__toasts = []; const t0 = window.toast; window.toast = (m) => { window.__toasts.push(String(m)); return t0(m); };
    // Rechargement simulé : aller-retour par la base (sérialisation JSON comprise)
    window.__reload = () => {
      const rows = Object.entries(collections()).flatMap(([kind, fn]) => fn().map(([id, data]) => ({ kind, id, data: JSON.parse(JSON.stringify(data)) })));
      applyRows(rows); render(); return rows.length;
    };
    window.__lastToast = () => window.__toasts[window.__toasts.length - 1] || '';
  });
  const check = async (name, fn, arg) => {
    try {
      const r = await page.evaluate(fn, arg);
      if (r === true) { pass++; out.push(`✅ [${dev.name}] ${name}`); }
      else { fail++; out.push(`❌ [${dev.name}] ${name} → ${JSON.stringify(r)}`); }
    } catch (e) { fail++; out.push(`❌ [${dev.name}] ${name} → EXCEPTION ${e.message.slice(0, 300)}`); }
  };

  // ---------- 01 · Recherche clients ----------
  await check('01 · « Adh » propose Adham (nom + téléphone), sans doublon après sélection', () => {
    S.clients.push({ _id: 'cl-adham', name: 'Adham', phone: '+1 (437) 688-6711', country: 'Canada', member: false, notes: '' });
    S.clients.push({ _id: 'cl-adham2', name: 'Adham Saleh', phone: '+971 50 111 2222', country: 'Émirats', member: true, notes: '' });
    const n0 = S.clients.length;
    newBooking(); S.F.client = 'Adh'; fSoft();
    const box = document.getElementById('fclient').innerText;
    if (!/Adham/.test(box) || !/437/.test(box) || !/Adham Saleh/.test(box)) return { box };
    const i = S.F._cm.findIndex((c) => c._id === 'cl-adham'); fPickClient(i);
    if (S.F.client !== 'Adham' || digits(S.F.phone) !== '14376886711' || S.F.clientId !== 'cl-adham') return { F: S.F.client, p: S.F.phone };
    if (!/Client du registre/.test(document.getElementById('fclient').textContent)) return 'pas de badge registre';
    S.F.time = '17:00'; S.F.lines = [{ m: 'X32', qty: 1, unit: 1300, custom: false }]; fSave(); closeModal();
    const b = S.bookings.find((x) => x.client === 'Adham' && x.time === '17:00');
    return (S.clients.length === n0 && b && b.clientId === 'cl-adham') || { n0, n: S.clients.length, cid: b?.clientId };
  });
  await check('01 · Sans majuscules ni accents : « elod » trouve Élodie ; « eLo » aussi', () => {
    S.clients.push({ _id: 'cl-elo', name: 'Élodie Martin', phone: '+33 6 11 22 33 44', country: 'France', member: false, notes: '' });
    newBooking(); S.F.client = 'elod'; fSoft(); const a = S.F._cm.some((c) => c._id === 'cl-elo');
    S.F.client = 'eLo'; fSoft(); const b = S.F._cm.some((c) => c._id === 'cl-elo');
    S.F.client = 'E'; fSoft(); const c1 = (S.F._cm || []).length === 0;
    S.F = null; go('booking');
    return (a && b && c1) || { a, b, c1 };
  });
  await check('01 · Recherche par téléphone conservée et création manuelle si aucun résultat', () => {
    const n0 = S.clients.length;
    newBooking(); S.F.phone = '6886'; fSoft(); const byPhone = S.F._cm.some((c) => c._id === 'cl-adham');
    S.F.phone = '+971 52 999 8888'; S.F.client = 'Zoé Inconnue'; fSoft();
    const none = !S.F._cm.length && /Nouveau client/.test(document.getElementById('fclient').innerText);
    S.F.time = '18:00'; S.F.lines = [{ m: 'GRZ', qty: 1, unit: 350, custom: false }]; fSave(); closeModal();
    const c = S.clients.find((x) => x.name === 'Zoé Inconnue');
    return (byPhone && none && S.clients.length === n0 + 1 && c && S.bookings.find((b) => b.client === 'Zoé Inconnue').clientId === c._id) || { byPhone, none };
  });

  // ---------- 02 · Catalogue des modèles ----------
  await check('02 · Flotte › Ajouter une machine › « Créer un nouveau modèle » puis machine ajoutée', () => {
    go('fleet'); vehicleModal();
    const sel = document.getElementById('nvm'); if (![...sel.options].some((o) => o.value === '__new')) return 'option absente';
    sel.value = '__new'; sel.dispatchEvent(new Event('change'));
    document.getElementById('mdn').value = 'Test Buggy 1000 · 2 places'; document.getElementById('mds').value = 'Test 2p';
    document.getElementById('mdw').value = '110 CV'; document.getElementById('mdf').value = 'buggy'; document.getElementById('mdp').value = '2';
    document.getElementById('mdp60').value = '999'; document.getElementById('mdp120').value = ''; modelSave('');
    const code = Object.keys(ACT).find((k) => ACT[k].name === 'Test Buggy 1000 · 2 places'); if (!code) return 'modèle non créé';
    if (document.getElementById('nvm').value !== code) return 'modèle non présélectionné';
    document.getElementById('nvi').value = 'TB-01'; addVehicle();
    window.__code = code;
    return (veh('TB-01')?.model === code && ACT[code].power === '110 CV' && priceOf(code, 60) === 999 && priceOf(code, 120) === null) || { v: veh('TB-01') };
  });
  await check('02 · Le nouveau modèle est proposé dans Booking ; booking créé avec son tarif', () => {
    const code = window.__code; newBooking();
    const opts = mSelect({ m: '' }, 0); if (!opts.includes('Test Buggy 1000')) return 'absent du sélecteur';
    S.F.client = 'Client Modèle Test'; S.F.time = '19:00'; S.F.date = addDays(TODAY, 2); fLineModel(0, code);
    if (+S.F.lines[0].unit !== 999) return { unit: S.F.lines[0].unit };
    fSave(); closeModal(); const b = S.bookings.find((x) => x.client === 'Client Modèle Test');
    window.__bm = b.id; return (b.items[code] === 1 && calc(b).total === 999) || { items: b.items };
  });
  await check('02 · Désactivation : retiré des sélecteurs, ancienne réservation intacte, suppression refusée', () => {
    const code = window.__code, b = bk(window.__bm), before = JSON.stringify({ i: b.items, u: b.unit, t: calc(b).total });
    modelArchive(code, true);
    const inBooking = mSelect({ m: '' }, 0).includes('Test Buggy 1000');
    vehicleModal(); const inFleet = [...document.getElementById('nvm').options].some((o) => o.value === code); closeModal();
    const keptLabel = svcLabel(b).includes('Test 2p'), after = JSON.stringify({ i: b.items, u: b.unit, t: calc(b).total });
    const editShows = mSelect({ m: code }, 0).includes('(archivé)');
    modelModal(code); const noDelete = !document.querySelector('#modal').innerText.includes('Supprimer'); closeModal();
    modelDelete(code); const still = !!ACT[code];
    return (!inBooking && !inFleet && keptLabel && before === after && editShows && noDelete && still) || { inBooking, inFleet, keptLabel, before, after, editShows, noDelete, still };
  });
  await check('02 · Modèle jamais utilisé : supprimable ; persistance du catalogue après rechargement', () => {
    modelModal(''); document.getElementById('mdn').value = 'Modèle Jetable'; document.getElementById('mds').value = 'Jetable'; document.getElementById('mdp').value = '1'; modelSave('');
    const k = Object.keys(ACT).find((x) => ACT[x].name === 'Modèle Jetable'); modelDelete(k);
    const gone = !ACT[k]; window.__reload();
    const code = window.__code;
    return (gone && ACT[code] && ACT[code].off === true && ACT[code].name === 'Test Buggy 1000 · 2 places' && !!veh('TB-01')) || { gone, m: ACT[code] };
  });

  // ---------- 03 · Durées ----------
  await check('03 · Choix 30 min + « Durée personnalisée » présents', () => {
    newBooking(); const h = durSelect(S.F); S.F = null; go('booking');
    return (h.includes('30 min') && h.includes('1 heure') && h.includes('2 heures') && h.includes('Durée personnalisée')) || h;
  });
  await check('03 · 30 min sans tarif configuré : prix manuel exigé, jamais inventé', () => {
    newBooking(); S.F.client = 'Test Durée'; S.F.time = '10:00'; S.F.date = addDays(TODAY, 3); fLineModel(0, 'X32'); fDur('30');
    const unitEmpty = S.F.lines[0].unit === '', warn = /Aucun tarif pour 30 min/.test(document.getElementById('sp0')?.innerHTML || '');
    const nb = S.bookings.length; fSave(); const blocked = S.bookings.length === nb && /Aucun tarif configuré/.test(__lastToast());
    fUnit(0, '700'); fSave(); closeModal(); const b = S.bookings.find((x) => x.client === 'Test Durée'); window.__bd = b?.id;
    return (unitEmpty && warn && blocked && b && b.dur === 30 && unitOf(b, 'X32') === 700 && bEnd(b) - toMin(b.time) === 30) || { unitEmpty, warn, blocked, dur: b?.dur };
  });
  await check('03 · Modifier à 45 min (durée personnalisée) : créneau, prix, résumé ; refus d\'une durée ≤ 0', () => {
    const b = bk(window.__bd); editBooking(b.id); fDur('custom');
    document.getElementById('durH').value = '0'; document.getElementById('durM').value = '0'; fDurHM(); const zeroRefused = S.F.dur === 30;
    document.getElementById('durH').value = '0'; document.getElementById('durM').value = '45'; fDurHM();
    const nb = JSON.stringify(b); fSave(); const blocked = JSON.stringify(b) === nb; // pas de tarif 45 min → prix manuel
    fUnit(0, '900'); const sum = document.getElementById('fsum').innerText;
    fSave(); closeModal();
    return (zeroRefused && blocked && b.dur === 45 && unitOf(b, 'X32') === 900 && bEnd(b) - toMin(b.time) === 45 && b.history.some((h) => /Durée : 30 min → 45 min/.test(h.x)) && /900/.test(sum)) || { zeroRefused, blocked, dur: b.dur, unit: unitOf(b, 'X32'), hist: b.history.map((h) => h.x) };
  });
  await check('03 · Tarif configuré 30 min appliqué automatiquement ; disponibilité calculée sur 30 min', () => {
    setModelPrice('X32', 30, '750'); newBooking(); fLineModel(0, 'X32'); fDur('30');
    const auto = +S.F.lines[0].unit === 750; S.F = null; go('booking');
    // Disponibilité : une X3 réservée 10:00-10:30 est libre à 10:40, occupée à 10:15
    const d = addDays(TODAY, 4), id0 = S.vehicles.find((v) => v.model === 'X32').id;
    const all = S.vehicles.filter((v) => v.model === 'X32').length;
    const hold = mkB({ date: d, time: '10:00', dur: 30, client: 'Hold', items: { X32: all }, unit: { X32: 750 } }); hold.vehicles = S.vehicles.filter((v) => v.model === 'X32').map((v) => v.id); S.bookings.push(hold);
    const busy = freeCount('X32', d, toMin('10:15'), 30), free = freeCount('X32', d, toMin('10:45'), 30);
    S.bookings = S.bookings.filter((x) => x !== hold);
    return (auto && busy <= 0 && free >= 1 && !!id0) || { auto, busy, free };
  });
  await check('03 · Persistance après rechargement (durée 45 min, prix manuel)', () => {
    window.__reload(); const b = bk(window.__bd);
    return (b && b.dur === 45 && unitOf(b, 'X32') === 900 && priceOf('X32', 30) === 750) || { dur: b?.dur };
  });

  // ---------- 04-06 · Filtres de dates ----------
  await check('04 · Date précise : champ lisible (date complète) + libellé JJ/MM/AAAA', () => {
    S.finPer = { k: 'date', date: '2026-12-01', from: TODAY, to: TODAY }; go('dashboard');
    const inp = document.querySelector('.perbar input[type=date]'); const w = inp?.getBoundingClientRect().width || 0;
    const txt = document.querySelector('.perbar').textContent;
    return (w >= 120 && inp.value === '2026-12-01' && /01\/12\/2026/.test(txt) && /Date/.test(txt) && /01\/12\/2026/.test(document.querySelector('.ph h1, h1')?.innerText + document.body.innerText)) || { w, txt };
  });
  await check('05 · Période : champs « Début » et « Fin » identifiés, 29/11/2026 → 05/12/2026 inclus', () => {
    S.finPer = { k: 'custom', date: TODAY, from: '2026-11-29', to: '2026-12-05' }; go('dashboard');
    const f = [...document.querySelectorAll('.perbar .fld')].map((x) => x.textContent.trim());
    const ws = [...document.querySelectorAll('.perbar input[type=date]')].map((i) => i.getBoundingClientRect().width);
    const txt = document.querySelector('.perbar').textContent, ins = [...document.querySelectorAll('.perbar input')];
    return (f[0].startsWith('Début') && f[1].startsWith('Fin') && ws.every((w) => w >= 120) && /Du 29\/11\/2026 au 05\/12\/2026 inclus/.test(txt) && ins[0].max === '2026-12-05' && ins[1].min === '2026-11-29') || { f, ws, txt };
  });
  await check('05 · Fin antérieure au début refusée (et début après la fin)', () => {
    setPer('to', '2026-11-20'); const a = S.finPer.to === '2026-12-05' && /avant le début/.test(__lastToast());
    setPer('from', '2026-12-10'); const b = S.finPer.from === '2026-11-29' && /après la fin/.test(__lastToast());
    return (a && b) || { a, b, per: S.finPer };
  });
  await check('06 · Bornes inclusives : 29/11 et 05/12 comptés, 28/11 et 06/12 exclus ; indicateurs et graphique suivent', () => {
    const mk = (d, u) => { const b = mkB({ date: d, time: '12:00', client: 'Borne ' + d, items: { GRZ: 1 }, unit: { GRZ: u }, pays: [{ mode: 'card', amount: u, at: '12:00', d }] }); S.bookings.push(b); return b; };
    const base = finAgg('2026-11-29', '2026-12-05').sales;
    mk('2026-11-28', 1); mk('2026-11-29', 10); mk('2026-12-05', 100); mk('2026-12-06', 1000);
    const after = finAgg('2026-11-29', '2026-12-05').sales;
    S.finPer = { k: 'custom', date: TODAY, from: '2026-11-29', to: '2026-12-05' }; S.dashTab = 'owner'; go('dashboard');
    const html = document.getElementById('view').innerHTML;
    go('finance'); const fin = document.querySelector('h1').innerText;
    S.bookings = S.bookings.filter((b) => !/^Borne /.test(b.client));
    return (r2(after - base) === 110 && html.includes('Ventes · du 29/11/2026 au 05/12/2026 inclus') && /29\/11\/2026/.test(fin) && html.includes('Storage / mois ·')) || { diff: after - base, fin };
  });

  // ---------- 07 · Staff ----------
  await check('07 · Modifier : renommer + Full time, présence inchangée, affectations suivent, persistance', () => {
    const s = S.staff.find((x) => x.name === 'Nazmul'); const i = S.staff.indexOf(s), st0 = s.status, sh0 = s.shift;
    const b = mkB({ date: addDays(TODAY, 1), time: '09:00', client: 'Guide test', items: { GRZ: 1 }, unit: { GRZ: 350 } }); b.guide = 'Nazmul'; S.bookings.push(b);
    staffDrawer('Nazmul'); if (!document.querySelector('#modal').innerText.includes('Modifier')) return 'bouton Modifier absent';
    staffEditModal(i); document.getElementById('sen').value = 'Nazmul Hossain'; document.getElementById('sef').checked = true; staffSave(i);
    window.__reload(); const s2 = S.staff.find((x) => x.name === 'Nazmul Hossain');
    return (s2 && s2.fullTime === true && s2.status === st0 && s2.shift === sh0 && bk(b.id).guide === 'Nazmul Hossain' && s2.log.some((l) => /Nom : Nazmul → Nazmul Hossain/.test(l.x))) || { s2 };
  });
  await check('07 · Décocher Full time conserve les horaires du shift', () => {
    const s = S.staff.find((x) => x.name === 'Nazmul Hossain'), i = S.staff.indexOf(s), sh = s.shift;
    staffEditModal(i); document.getElementById('sef').checked = false; staffSave(i); closeModal();
    return (s.fullTime === false && s.shift === sh) || { s };
  });
  await check('07 · Archiver : affectation future signalée, confirmation, historique consultable', () => {
    const s = S.staff.find((x) => x.name === 'Nazmul Hossain'), i = S.staff.indexOf(s);
    staffArchiveModal(i); const warn = /[1-9]\d* affectation\(s\) à venir/.test(document.querySelector('#modal').textContent);
    const notYet = !s.archived; staffArchive(i); closeModal();
    const out = !staffOn().includes(s) && !document.getElementById('view').innerText.includes('Nazmul Hossain');
    go('staff'); S.staffArch = true; render(); const listed = document.getElementById('view').innerText.includes('Nazmul Hossain');
    staffDrawer('Nazmul Hossain'); const hist = /Sorties affectées/.test(document.querySelector('#modal').textContent) && /Archivé le/.test(document.querySelector('#modal').textContent); closeModal();
    window.__reload(); const kept = S.staff.find((x) => x.name === 'Nazmul Hossain')?.archived === true;
    return (warn && notYet && out && listed && hist && kept) || { warn, notYet, out, listed, hist, kept };
  });

  // ---------- 08 · Commission ----------
  await check('08 · 560 AED : 70 % → 60 % ⇒ agent 336, Wild 224 ; total et paiements inchangés ; journal', () => {
    S.agents.kod = { id: 'kod', name: 'King of desert', pct: 70, phone: '' };
    const b = mkB({ date: TODAY, time: '22:00', client: 'ibrahim', items: { X32: 1 }, unit: { X32: 560 }, agentId: 'kod', pays: [{ mode: 'card', amount: 560, at: '22:00', d: TODAY }] });
    b.status = 'done'; S.bookings.push(b); window.__bc = b.id;
    const c0 = calc(b); if (!(c0.agentPart === 392 && c0.wildPart === 168)) return { c0 };
    openB(b.id); if (!document.querySelector('#modal').innerText.includes('Modifier la commission')) return 'bouton absent (booking terminé)';
    commModal(b.id); document.getElementById('cmP').value = '60'; commPreview(b.id);
    const prev = document.getElementById('cmPrev').innerText; if (!/336/.test(prev) || !/224/.test(prev)) return { prev };
    document.getElementById('cmW').value = 'geste commercial'; commSave(b.id); closeModal();
    const c1 = calc(b);
    return (c1.total === 560 && c1.paid === 560 && c1.agentPart === 336 && c1.wildPart === 224 && c1.agentOwes === -336 && b.pct === 60 && b.pctInit === 70 && S.agents.kod.pct === 70 && b.history.some((h) => /Commission modifiée : 70 % → 60 %/.test(h.x))) || { c1, pct: b.pct };
  });
  await check('08 · Taux hors 0-100 % refusé', () => {
    const b = bk(window.__bc); commModal(b.id);
    document.getElementById('cmP').value = '120'; commSave(b.id); const a = b.pct === 60;
    document.getElementById('cmP').value = '-5'; commSave(b.id); const c = b.pct === 60; closeModal();
    return (a && c) || { pct: b.pct };
  });
  await check('08 · Commission déjà réglée : règlement conservé, ajustement visible dans le solde agent', () => {
    const b = bk(window.__bc), m = b.date.slice(0, 7);
    S.settlements.push({ agentId: 'kod', month: m, amount: -336, date: TODAY });
    const p0 = agentPeriod(S.agents.kod, m);
    commModal(b.id); const note = /Des règlements/.test(document.querySelector('#modal').innerText);
    document.getElementById('cmP').value = '50'; commSave(b.id); closeModal();
    const p1 = agentPeriod(S.agents.kod, m);
    const kept = S.settlements.some((x) => x.agentId === 'kod' && x.amount === -336);
    const log = b.history.some((h) => /ajustement/.test(h.x));
    return (note && kept && log && calc(b).agentPart === 280 && p1.comm === r2(p0.comm - 56) && p1.toAgent === r2(p0.toAgent - 56)) || { note, kept, log, p0: [p0.comm, p0.toAgent, p0.restAgent], p1: [p1.comm, p1.toAgent, p1.restAgent] };
  });
  await check('08 · Persistance après rechargement de la dérogation', () => {
    window.__reload(); const b = bk(window.__bc);
    return (b.pct === 50 && b.pctInit === 70 && b.pctOverride?.to === 50 && calc(b).agentPart === 280) || { b: [b.pct, b.pctInit] };
  });

  // ---------- Droits ----------
  await check('Droits : hors Direction, pas de bouton commission ni catalogue ni Modifier/Archiver staff', () => {
    S.role = 'manager'; const b = bk(window.__bc);
    openB(b.id); const a = !document.querySelector('#modal').innerText.includes('Modifier la commission'); closeModal();
    go('fleet'); const c = !document.getElementById('view').innerText.match(/\bModèles\b/);
    staffDrawer('Calvin'); const d = !/Archiver/.test(document.querySelector('#modal').innerText); closeModal();
    const p = b.pct; commSave(b.id); const e = b.pct === p; modelsModal(); const f = !document.querySelector('#modal').innerHTML.includes('Catalogue des modèles');
    S.role = 'owner'; closeModal();
    return (a && c && d && e && f) || { a, c, d, e, f };
  });
  await check('Non-régression : booking 1 h classique (prix catalogue) toujours correct', () => {
    newBooking(); S.F.client = 'Classique'; S.F.time = '15:00'; fLineModel(0, 'MR2'); fSave(); closeModal();
    const b = S.bookings.find((x) => x.client === 'Classique');
    return (b.dur === 60 && calc(b).total === 1600 && svcLabel(b) === 'Maverick R 2p') || { dur: b.dur, t: calc(b).total };
  });

  // Captures (pour contrôle visuel)
  await page.evaluate(() => { S.finPer = { k: 'custom', date: TODAY, from: '2026-11-29', to: '2026-12-05' }; S.dashTab = 'owner'; go('dashboard'); });
  await page.screenshot({ path: `/tmp/dec06-${dev.name}-dashboard.png` });
  await page.evaluate(() => { newBooking(); S.F.client = 'Adh'; fSoft(); });
  await page.screenshot({ path: `/tmp/dec06-${dev.name}-recherche.png` });
  if (errors.length) { fail++; out.push(`❌ [${dev.name}] erreurs JS : ` + errors.slice(0, 5).join(' | ')); } else { pass++; out.push(`✅ [${dev.name}] aucune erreur JS`); }
  await ctx.close();
}
console.log(out.join('\n') + `\n\n${pass} réussis · ${fail} échoués`);
await browser.close(); srv.kill();
process.exit(fail ? 1 : 0);
