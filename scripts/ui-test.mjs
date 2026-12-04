// Tests fonctionnels de l'appli en mode démo (Playwright), scénarios du PDF inclus.
// Prérequis : Playwright + Chromium installés (npx playwright install chromium). Lancement : node scripts/ui-test.mjs
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const srv = spawn('node', ['scripts/dev-server.js'], { cwd: '/home/claude/wa-ops', stdio: 'pipe' });
await new Promise((res) => { srv.stdout.on('data', (d) => { if (String(d).match(/http|écoute|listen|port/i)) res(); }); setTimeout(res, 2500); });

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto('http://127.0.0.1:3000/', { waitUntil: 'domcontentloaded' }).catch(async () => {
  await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
});
await page.waitForFunction(() => { try { return typeof S !== 'undefined' && document.querySelector('#view').innerHTML.length > 100 } catch (e) { return false } }, { timeout: 15000 });

let pass = 0, fail = 0;
const results = [];
async function check(name, fn) {
  try {
    const r = await page.evaluate(fn);
    if (r === true) { pass++; results.push('✅ ' + name); }
    else { fail++; results.push('❌ ' + name + ' → ' + JSON.stringify(r)); }
  } catch (e) { fail++; results.push('❌ ' + name + ' → EXCEPTION ' + e.message.slice(0, 200)); }
}

// ---------- 01 · Interface Owner ----------
await check('Owner : contrat/briefing ne bloquent pas (blockers vides hors paiement)', () => {
  S.role = 'owner';
  const b = mkB({ date: TODAY, time: '16:30', client: 'Test Owner', phone: '+971500000001', items: { X32: 1 }, unit: { X32: 1300 }, pays: [{ mode: 'card', amount: 1300, at: '10:00', d: TODAY }] });
  S.bookings.push(b);
  const ks = blockers(b).map(x => x.k);
  return !ks.includes('contract') && !ks.includes('brief') || ks;
});
await check('Réception : contrat/briefing restent obligatoires', () => {
  S.role = 'reception';
  const b = S.bookings.find(x => x.client === 'Test Owner');
  const ks = blockers(b).map(x => x.k);
  S.role = 'owner';
  return (ks.includes('contract') && ks.includes('brief')) || ks;
});
await check('Owner : checklist du détail masque Contrat/Briefing', () => {
  const b = S.bookings.find(x => x.client === 'Test Owner');
  b.arrivedAt = now(); b.arrivedDate = TODAY;
  openB(b.id);
  const html = document.querySelector('#modal').innerHTML;
  const ok = !html.includes('Faire signer') && !html.includes('Lancer le briefing') && !html.includes('Contrat non signé') && !html.includes('Briefing sécurité non validé');
  closeModal();
  return ok || html.slice(0, 150);
});
await check('Démarrage owner sans contrat → journalisé, jamais de fausse signature', () => {
  const b = S.bookings.find(x => x.client === 'Test Owner');
  doStart(b.id); closeModal();
  const logged = b.history.some(h => h.x.includes('Départ autorisé par la Direction sans'));
  return (b.status === 'riding' && b.contract === false && b.briefing === false && logged) || { st: b.status, c: b.contract, logged };
});
await check('Retard d\'arrivée cohérent : 00:31 le lendemain d\'un booking 16:30 ≠ « à l\'heure »', () => {
  const b = mkB({ date: TODAY, time: '16:30', client: 'Test Retard', phone: '+971500000002', items: { GRZ: 1 } });
  S.bookings.push(b);
  b.arrivedAt = 31; b.arrivedDate = addDays(TODAY, 1);
  const m = bLate(b); const t = lateTxt(m);
  return (m === 481 && t.includes('retard') && !t.includes('heure')) || { m, t };
});
await check('Arrivée en avance → « en avance », pas « à l\'heure »', () => {
  const b = S.bookings.find(x => x.client === 'Test Retard');
  b.arrivedAt = toMin('16:00'); b.arrivedDate = TODAY;
  return lateTxt(bLate(b)).includes('en avance') || lateTxt(bLate(b));
});

// ---------- 02 · Modification complète + trop-perçu (scénario du PDF) ----------
await check('Carte booking : bouton « Modifier le booking » visible', () => {
  const b = S.bookings.find(x => x.client === 'Test Owner');
  return bkRow(b, false).includes('Modifier le booking');
});
await check('Scénario PDF : 5 X3 à 5 000 AED (1 000 lien + 4 000 carte), agent 70 %', () => {
  S.agents.a9 = { id: 'a9', name: 'King of desert', pct: 70, phone: '' };
  const b = mkB({ date: TODAY, time: '18:00', client: 'Test PDF', phone: '+971500000003', items: { X32: 5 }, unit: { X32: 1000 }, agentId: 'a9', pays: [{ mode: 'lien', amount: 1000, at: '09:00', d: TODAY }, { mode: 'card', amount: 4000, at: '09:05', d: TODAY }] });
  S.bookings.push(b);
  const c = calc(b);
  return (c.total === 5000 && c.paid === 5000 && c.rest === 0 && c.pct === 70) || c;
});
await check('Passage à 4 X3 : trop-perçu de 1 000 détecté, enregistrement bloqué sans choix explicite', () => {
  const b = S.bookings.find(x => x.client === 'Test PDF');
  editBooking(b.id);
  S.F.lines[0].qty = 4;
  const before = b.pays.length;
  fSave(); // doit refuser : pas de choix fait
  const stillEditing = S.F != null;
  const place = fPlaceHtml(calc(fBooking(S.F)));
  return (stillEditing && b.pays.length === before && place.includes('Trop-perçu : 1,000 AED')) || { stillEditing, place: place.slice(0, 120) };
});
await check('Remboursement du trop-perçu : total 4 000, agent 2 800, Wild 1 200, paiements conservés + ligne négative', () => {
  S.F.overAction = 'refund'; S.F.overMode = 'cash'; S.F.why = 'Le client passe à 4 machines';
  fSave(); closeModal();
  const b = S.bookings.find(x => x.client === 'Test PDF');
  const c = calc(b);
  const refund = b.pays.find(p => p.amount === -1000);
  const kept = b.pays.filter(p => p.amount > 0).reduce((s, p) => s + p.amount, 0);
  const hist = b.history.some(h => h.x.includes('Trop-perçu remboursé'));
  return (c.total === 4000 && c.agentPart === 2800 && c.wildPart === 1200 && c.paid === 4000 && !!refund && kept === 5000 && hist) || { c, refund: !!refund, kept, hist };
});
await check('Avoir explicite : surplus conservé et tracé, jamais de paiement effacé', () => {
  const b = mkB({ date: TODAY, time: '19:00', client: 'Test Avoir', phone: '+971500000004', items: { SP2: 2 }, unit: { SP2: 1000 }, pays: [{ mode: 'card', amount: 2000, at: '09:00', d: TODAY }] });
  S.bookings.push(b);
  editBooking(b.id);
  S.F.lines[0].qty = 1;
  S.F.overAction = 'avoir';
  fSave(); closeModal();
  const c = calc(b);
  const av = (b.avoirs || []).reduce((s, a) => s + a.amount, 0);
  return (av === 1000 && c.paid === 2000 && b.history.some(h => h.x.includes('Avoir client créé'))) || { av, paid: c.paid };
});
await check('Ré-édition après avoir : pas de nouveau trop-perçu réclamé', () => {
  const b = S.bookings.find(x => x.client === 'Test Avoir');
  editBooking(b.id);
  const place = fPlaceHtml(calc(fBooking(S.F)));
  S.F = null; go('booking');
  return (!place.includes('Trop-perçu') && place.includes('Avoir client existant')) || place.slice(0, 160);
});
await check('Changement de date : planning mis à jour sans conflit véhicule, journal bDiff rempli', () => {
  const b = S.bookings.find(x => x.client === 'Test PDF');
  const hadDiff = b.history.some(h => h.x.includes('Modification :') && h.x.includes('Activité'));
  editBooking(b.id);
  S.F.date = addDays(TODAY, 3); S.F.why = 'report client';
  fSave(); closeModal();
  const noClash = b.vehicles.every(vid => !S.bookings.some(o => o.id !== b.id && o.date === b.date && ['up', 'riding'].includes(o.status) && o.vehicles.includes(vid) && bStart(o) < toMin(b.time) + durOf(b) && bEnd(o) + 10 > toMin(b.time)));
  const dated = b.history.some(h => h.x.includes('Date'));
  return (b.date === addDays(TODAY, 3) && noClash && hadDiff && dated) || { d: b.date, v: b.vehicles, noClash, hadDiff, dated };
});

// ---------- 03 · Centre d'actions ----------
await check('Jamais d\'alerte de retard à 0 min ; retard justifié disparaît', () => {
  const s0 = S.staff.find(x => x.name === 'Ahmed'); // late 14 en démo
  S.staff.push({ _id: 'tst', name: 'Nazmul T', role: 'guide', shift: '08-20', status: 'late', in: '08:00', late: 0, day: TODAY });
  const a1 = alerts().filter(a => a.t.includes('en retard') && a.t.includes('Nazmul T')).length;
  const a2 = alerts().filter(a => a.t.includes('Ahmed en retard')).length;
  justifyLate(S.staff.indexOf(s0), 'circulation'); closeModal();
  const a3 = alerts().filter(a => a.t.includes('Ahmed en retard')).length;
  return (a1 === 0 && a2 === 1 && a3 === 0 && s0.log.some(l => l.x.includes('justifié'))) || { a1, a2, a3 };
});
await check('Fiche employé : correction de pointage recalcule le retard et journalise', () => {
  const s = S.staff.find(x => x.name === 'Ahmed');
  fixPunch(S.staff.indexOf(s), '10:02'); closeModal();
  return (s.in === '10:02' && s.late === 2 && s.status === 'present' && s.log.some(l => l.x.includes('Pointage corrigé'))) || { in: s.in, late: s.late, st: s.status };
});
await check('Fiche machine : échéance de service refusée sans justification, acceptée avec', () => {
  const v = S.vehicles.find(x => x.id === 'GRZ-04');
  machineModal('GRZ-04');
  document.querySelector('#msvc').value = '260';
  document.querySelector('#msvcwhy').value = '';
  moveService('GRZ-04');
  const unchanged = v.svcAt === 250;
  document.querySelector('#msvc').value = '260';
  document.querySelector('#msvcwhy').value = 'pièce commandée, arrive lundi';
  moveService('GRZ-04');
  const ok = v.svcAt === 260 && S.maintLog.some(m => m.v === 'GRZ-04' && m.type.includes('Échéance') && m.parts.includes('pièce commandée'));
  closeModal();
  return (unchanged && ok) || { unchanged, svcAt: v.svcAt };
});
await check('Fiche machine : blocage / remise en service journalisés', () => {
  const v = S.vehicles.find(x => x.id === 'X2-01');
  machineModal('X2-01'); blockMachine('X2-01');
  const blocked = v.status === 'maintenance';
  blockMachine('X2-01'); closeModal();
  return (blocked && v.status === 'available' && S.maintLog.filter(m => m.v === 'X2-01' && m.type.includes('Machine')).length >= 2) || { blocked, st: v.status };
});
await check('Règlement partiel agent : moitié payée, le reste dû reste visible', () => {
  const m = TODAY.slice(0, 7);
  const b = mkB({ date: TODAY, time: '11:00', client: 'Test Settle', phone: '+971500000005', items: { GRZ: 2 }, unit: { GRZ: 500 }, agentId: 'a9', status: 'done', pays: [{ mode: 'agent', amount: 1000, at: '10:00', d: TODAY }] });
  S.bookings.push(b); // agent a encaissé 1 000, commission 70 % = 700 → doit 300 à Wild
  const a = S.agents.a9;
  const before = agentPeriod(a, m);
  if (!(before.restWild > 0)) return { skip: 'pas de dette', restWild: before.restWild, restAgent: before.restAgent };
  settleModal('a9', m);
  document.querySelector('#stAmt').value = String(r2(before.restWild / 2));
  doSettle('a9', m);
  const after = agentPeriod(a, m);
  return (Math.abs(after.restWild - r2(before.restWild / 2)) < 0.01 && after.restAgent < 0.01) || { before: before.restWild, after: after.restWild, ra: after.restAgent };
});

// ---------- 04 · Storage ----------
await check('Contrats storage en cartes cliquables + fiche avec actions', () => {
  S.role = 'owner'; go('storage');
  const html = document.querySelector('#view').innerHTML;
  const s = S.storage[0];
  stDetail(s.id);
  const m = document.querySelector('#modal').innerHTML;
  const ok = html.includes('clique une carte') && m.includes('Modifier / changer d\'offre') && m.includes('Résilier');
  closeModal();
  return ok || { card: html.includes('clique une carte'), modal: m.slice(0, 100) };
});
await check('Modification contrat : place occupée refusée, capacité vérifiée, prix spécial appliqué', () => {
  const s = S.storage[0], other = S.storage[1];
  stEditModal(s.id);
  document.querySelector('#sedS').value = other.spot; // place déjà prise
  stEditSave(s.id);
  const refused = s.spot !== other.spot;
  stEditModal(s.id);
  document.querySelector('#sedP').value = '1750';
  document.querySelector('#sedW').value = 'geste commercial';
  stEditSave(s.id);
  const ok = s.price === 1750 && stMonthly(s) === 1750 && (s.history || []).some(h => h.x.includes('Prix spécial'));
  closeModal();
  return (refused && ok) || { refused, price: s.price, m: stMonthly(s) };
});
await check('Changement de grille tarifaire : jamais rétroactif sans confirmation (tarifs figés)', () => {
  const olds = STORAGE.quad.storage;
  const aff = S.storage.filter(x => x.active && x.type === 'quad' && x.plan === 'storage' && (x.price == null || x.price === ''));
  stTarif('quad', 'storage', olds + 100);
  stTarifGo(false); // garder leur tarif
  const frozen = aff.every(x => x.price === olds);
  const ok = STORAGE.quad.storage === olds + 100 && frozen;
  STORAGE.quad.storage = olds; // remet pour la suite
  return ok || { frozen, grid: STORAGE.quad.storage };
});
await check('Résiliation : place libérée, paiements et historique conservés', () => {
  const s = S.storage[0];
  s.payments.push({ month: TODAY.slice(0, 7), amount: stMonthly(s), mode: 'card', date: TODAY });
  const nPay = s.payments.length;
  stTerminate(s.id); closeModal();
  const ok = s.active === false && s.payments.length === nPay && (s.history || []).some(h => h.x.includes('résilié'));
  stReactivate(s.id); closeModal();
  return (ok && s.active === true) || { active: s.active, nPay: s.payments.length };
});
await check('Suppression refusée quand le contrat a des paiements', () => {
  const s = S.storage[0];
  const n = S.storage.length;
  stDeleteC(s.id);
  return (S.storage.length === n) || { n, after: S.storage.length };
});
await check('Capacité : nouveau contrat refusé au-delà de 8 dirt bikes', () => {
  const base = S.storage.filter(x => x.active && x.type === 'bike').length;
  for (let i = base; i < 8; i++) S.storage.push({ id: 'TB' + i, phone: '+971500000009', vehicle: 'KTM test', type: 'bike', plan: 'storage', spot: 'MT-' + i, start: TODAY, paidThrough: TODAY.slice(0, 7), locker: false, payments: [], active: true });
  stContractModal();
  document.querySelector('#scp').value = '+971500000010';
  document.querySelector('#scn').value = 'Cap Test';
  document.querySelector('#sct').value = 'bike';
  document.querySelector('#scv').value = 'KTM cap';
  document.querySelector('#scs').value = 'MT-99';
  const n = S.storage.length;
  saveContract();
  const refused = S.storage.length === n;
  closeModal();
  S.storage = S.storage.filter(x => !String(x.id).startsWith('TB'));
  return refused || { n, after: S.storage.length };
});

// ---------- 05/06 · Finance & Dashboard période ----------
await check('Sélecteur de période : hier / mois précédent / personnalisée calculés juste', () => {
  S.finPer = { k: 'yesterday', date: TODAY, from: TODAY, to: TODAY };
  const y = finRangeOf();
  S.finPer.k = 'prevmonth';
  const p = finRangeOf();
  S.finPer = { k: 'custom', from: addDays(TODAY, -3), to: addDays(TODAY, -1) };
  const c = finRangeOf();
  const okY = y.from === addDays(TODAY, -1) && y.from === y.to;
  const okP = p.to === addDays(TODAY.slice(0, 7) + '-01', -1) && p.from === p.to.slice(0, 7) + '-01';
  const okC = c.from === addDays(TODAY, -3) && c.to === addDays(TODAY, -1);
  return (okY && okP && okC) || { y, p, c };
});
await check('Storage jamais compté jour par jour : agrégat = paiements reçus sur la période', () => {
  const from = addDays(TODAY, -30), to = TODAY;
  const F = finAgg(from, to);
  const direct = S.storage.flatMap(s => s.payments).filter(p => p.date >= from && p.date <= to).reduce((s, p) => s + p.amount, 0);
  return (Math.abs(F.stIn - direct) < 0.01) || { stIn: F.stIn, direct };
});
await check('Encaissements par date réelle ≠ ventes par date de prestation (pas de double compte)', () => {
  const b = S.bookings.find(x => x.client === 'Test PDF'); // prestation J+3, payé aujourd'hui
  const Ftoday = finAgg(TODAY, TODAY);
  const Ffuture = finAgg(addDays(TODAY, 3), addDays(TODAY, 3));
  const encToday = Ftoday.enc; // inclut les 5 000 − 1 000 payés/remboursés aujourd'hui
  const salesFuture = Ffuture.sales; // inclut la vente de 4 000 à J+3
  const notInToday = !Ftoday.bs.includes(b), inFuture = Ffuture.bs.includes(b);
  return (notInToday && inFuture && encToday >= 4000 && salesFuture >= 4000) || { notInToday, inFuture, encToday, salesFuture };
});
await check('Dashboard : sélecteur présent, graphique adapté à la période, période conservée vers Finance', () => {
  S.finPer = { k: 'week', date: TODAY, from: TODAY, to: TODAY };
  go('dashboard'); S.dashTab = 'owner'; render();
  const d = document.querySelector('#view').innerHTML;
  const hasBar = d.includes('Période personnalisée') && d.includes('Cette semaine');
  const chartAdapted = d.includes('Ventes · cette semaine');
  go('finance');
  const f = document.querySelector('#view').innerHTML;
  const kept = f.includes('Finance · cette semaine');
  go('dashboard');
  return (hasBar && chartAdapted && kept) || { hasBar, chartAdapted, kept };
});
await check('Clôture de caisse réservée à la journée en cours', () => {
  S.finPer = { k: 'yesterday', date: TODAY, from: TODAY, to: TODAY };
  go('finance');
  const f = document.querySelector('#view').innerHTML;
  const noBtn = !f.includes('onclick="cashModal()"');
  const note = f.includes('liée à une journée');
  S.finPer = { k: 'today', date: TODAY, from: TODAY, to: TODAY };
  go('finance');
  const f2 = document.querySelector('#view').innerHTML;
  const btn = f2.includes('cashModal()');
  go('dashboard');
  return (noBtn && note && btn) || { noBtn, note, btn };
});
await check('Storage / mois reste un indicateur mensuel distinct et daté', () => {
  go('dashboard'); S.dashTab = 'owner'; render();
  const d = document.querySelector('#view').innerHTML;
  go('dashboard');
  return d.includes('Storage / mois ·') && d.includes('indicateur mensuel') || false;
});

const out = results.join('\n') + `\n\n${pass} réussis · ${fail} échoués` + (errors.length ? '\nERREURS JS:\n' + errors.slice(0, 10).join('\n') : '\nAucune erreur JS');
console.log(out);
await browser.close();
srv.kill();
process.exit(fail || errors.length ? 1 : 0);
