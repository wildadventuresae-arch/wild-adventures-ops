// Tests UI des demandes du 19/12 (mode démo) : node scripts/ui-test-dec19.mjs [port]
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
const T = async (name, fn) => { try { const r = await pg.evaluate(fn); res.push([r === true ? 'OK ' : 'KO ', name, r === true ? '' : JSON.stringify(r)]); } catch (e) { res.push(['ERR', name, e.message.slice(0, 200)]); } };

await T('réception : briefing visible mais sans bouton', () => {
  setRole('reception');
  const b = S.bookings.find((x) => isToday(x) && x.status === 'up' && !x.briefing);
  if (!b) return 'pas de booking test';
  const bl = blockers(b).find((x) => x.k === 'brief');
  openB(b.id); const html = document.querySelector('#modal').innerHTML;
  closeModal();
  return !!bl && bl.btn === '' && !html.includes('Lancer le briefing') && html.includes('Briefing sécurité à faire par le guide');
});

await T('guide : arrivé → briefing → départ → fin avec heures avant corrigées', async () => {
  setRole('owner');
  const b = S.bookings.find((x) => isToday(x) && x.status === 'up' && fleetItems(x).length);
  // préparation par la réception : tout sauf briefing
  b.contract = true; b.briefing = false; b.arrivedAt = null; b.guide = 'Calvin';
  const c = calc(b); if (c.rest > 0) b.pays.push({ mode: 'card', amount: c.rest, at: '10:00', d: TODAY });
  const need = fleetItems(b).reduce((a, [m, q]) => a + q, 0);
  b.vehicles = S.vehicles.filter((v) => v.status === 'available' && fleetItems(b).some(([m]) => m === v.model)).slice(0, need).map((v) => v.id);
  Object.keys(b.gear || {}).forEach((k) => { b.gear[k] = Array.from({ length: b.items[k] || 1 }, () => ({ helmet: 'M', suit: 'M', boots: '42' })); });
  setRole('guide'); S.guideName = 'Calvin'; S.guideTab = 'ride';
  // le guide voit sa prochaine sortie : on force celle-ci en premier
  S.bookings.filter((x) => x !== b && x.guide === 'Calvin' && isToday(x) && ['up', 'riding'].includes(x.status)).forEach((x) => { x.guide = 'Omar'; });
  render();
  const v = document.querySelector('#view').textContent;
  if (!/Client arrivé/.test(v) || !/Briefing sécurité/.test(v) || !/D[ée]part/i.test(v)) return 'boutons absents : ' + v.slice(0, 300);
  guideStart(b.id); if (b.status === 'riding') return 'démarré sans arrivée';
  arrived(b.id); guideStart(b.id);
  const m1 = document.querySelector('#modal').innerText; closeModal();
  if (!/Briefing sécurité/.test(m1) || b.status === 'riding') return 'briefing non exigé : ' + m1.slice(0, 80);
  b.briefing = true; // (vidéo testée à part)
  const bl = blockers(b).filter((x) => x.k !== 'brief' && x.k !== 'guide');
  if (bl.length) return 'bloqué : ' + bl.map((x) => x.k).join(',');
  guideStart(b.id); const m2 = document.querySelector('#modal').innerText;
  if (!/Démarrer la sortie/.test(m2)) return 'pas de modal départ';
  doStart(b.id); closeModal(); if (b.status !== 'riding') return 'pas en sortie';
  endModal(b.id); const vid = b.vehicles[0]; const h0 = veh(vid).hours;
  document.getElementById('eb-' + vid).value = (h0 + 1).toFixed(1); document.getElementById('eh-' + vid).value = (h0 + 1.5).toFixed(1);
  b.vehicles.slice(1).forEach((x) => { document.getElementById('eh-' + x).value = (veh(x).hours + 0.5).toFixed(1); });
  doEnd(b.id); closeModal();
  window.__b = b.id;
  return b.status === 'done' && Math.abs(b.engine[vid].before - (h0 + 1)) < 0.01 && Math.abs(veh(vid).hours - (h0 + 1.5)) < 0.01 && b.history.some((x) => /heures moteur avant corrigées/.test(x.x));
});

await T('modifier le retour et les heures moteur', () => {
  setRole('owner'); const b = bk(window.__b), vid = b.vehicles[0], h = veh(vid).hours, e = b.engine[vid];
  openB(b.id); if (!/Modifier/.test(document.querySelector('#modal').innerText)) return 'pas de bouton';
  retEditModal(b.id); document.getElementById('rt').value = '18:40'; document.getElementById('ra-' + vid).value = (e.after + 0.4).toFixed(1); document.getElementById('rw').value = 'compteur mal lu';
  retEditSave(b.id); closeModal();
  return b.retAt === '18:40' && Math.abs(veh(vid).hours - (h + 0.4)) < 0.01 && b.history.at(-1).why === 'compteur mal lu';
});

await T('alerte guide → Centre d\'actions → traitée', () => {
  setRole('guide'); S.guideName = 'Calvin'; S.guideTab = 'home'; render();
  if (!/Alerte/.test(document.querySelector('#view').innerText)) return 'pas de bouton alerte';
  alertModal(); sendAlert(); const still = !!document.querySelector('#modal .altypes'); // type obligatoire
  S._al.type = 'Panne'; document.getElementById('ald').value = 'moteur coupé'; document.getElementById('alv').value = S.vehicles[0].id; sendAlert();
  const inc = S.incidents.at(-1);
  setRole('owner'); const a = alerts().find((x) => /Alerte Panne/.test(x.t));
  if (!still || !inc.urgent || !inc.open || !a) return [still, inc, !!a];
  alertDone(uidOf(inc)); document.getElementById('ard').value = 'récupérée';
  [...document.querySelectorAll('#modal button')].find((x) => /Marquer traitée/.test(x.textContent)).click();
  return inc.open === false && inc.doneNote === 'récupérée' && !alerts().some((x) => /Alerte Panne/.test(x.t));
});

await T('modifier un incident', () => {
  setRole('owner'); const inc = S.incidents.at(-1), id = uidOf(inc);
  go('maintenance'); if (!/Incidents et alertes/.test(document.querySelector('#view').textContent)) return 'pas de liste';
  incidentModal('', '', null, id); document.getElementById('idsc').value = 'moteur remplacé'; document.getElementById('ic').value = 350; createIncident(); closeModal();
  return inc.desc === 'moteur remplacé' && inc.cost === 350 && S.incidents.filter((x) => uidOf(x) === id).length === 1;
});

await T('tâches : créer, assigner, guide la voit, modifier, supprimer', () => {
  setRole('owner'); go('tasks');
  if (!/Nouvelle tâche/.test(document.querySelector('#view').innerText)) return 'vue absente';
  taskEdit(); document.getElementById('tkn').value = 'Vérifier les casques'; document.getElementById('tkw').value = 'Calvin'; document.getElementById('tkr').value = 'once'; document.getElementById('tkd').value = TODAY; document.getElementById('tkp').checked = false; taskSave(null);
  const t = S.tasks.at(-1);
  setRole('guide'); S.guideName = 'Calvin'; S.guideTab = 'tasks'; render();
  const seen = /Vérifier les casques/.test(document.querySelector('#view').innerText);
  setRole('owner'); taskEdit(S.tasks.indexOf(t)); document.getElementById('tkn').value = 'Vérifier casques + lunettes'; taskSave(S.tasks.indexOf(t));
  const edited = t.name === 'Vérifier casques + lunettes';
  const n = S.tasks.length; taskEdit(S.tasks.indexOf(t)); const del = [...document.querySelectorAll('#modal button')].find((x) => /Supprimer/.test(x.textContent)); del.click(); del.click();
  return seen && edited && S.tasks.length === n - 1 && t.repeat === 'once';
});

await T('tâche pour la réception dans son Centre d\'actions', () => {
  setRole('owner'); S.staff.push({ name: ROLES.reception.name, role: 'reception', shift: '08-17', status: 'present' });
  S.tasks.push({ _id: 't-r', who: ROLES.reception.name, name: 'Ranger le comptoir', time: '17:00', repeat: 'daily' });
  setRole('reception'); return alerts().some((a) => /Ranger le comptoir/.test(a.t));
});

await T('modifier / supprimer un paiement', () => {
  setRole('owner'); const b = S.bookings.find((x) => x.pays.length >= 1 && x.status !== 'draft');
  openB(b.id); const has = /Paiements/.test(document.querySelector('#modal').textContent);
  const a0 = b.pays[0].amount; payEditModal(b.id, 0); document.getElementById('pea').value = a0 + 10; document.getElementById('pew').value = 'erreur'; payEditSave(b.id, 0);
  const ok1 = b.pays[0].amount === a0 + 10 && b.history.at(-1).why === 'erreur';
  const n = b.pays.length; payEditModal(b.id, 0); payEditSave(b.id, 0, true); closeModal();
  return has && ok1 && b.pays.length === n - 1;
});

await T('modifier un service BBQ', () => {
  setRole('owner'); go('storage'); const x = S.services[0];
  serviceModal(x.id); document.getElementById('svx').value = 999; document.getElementById('svn').value = 'modifié'; saveService();
  return x.price === 999 && x.note === 'modifié' && S.services.filter((y) => y.id === x.id).length === 1;
});

await T('membership : nouvelle remise, anciens bookings figés', () => {
  setRole('owner'); const b = S.bookings.find((x) => x.member && calc(x).disc > 0); if (!b) return 'pas de booking member';
  const d0 = calc(b).disc; memberModal(); document.getElementById('mpa').value = 25; document.getElementById('mpc').value = 15; memberSave();
  const nb = mkB({ phone: b.phone, member: true, items: { ...b.items }, unit: { ...b.unit } });
  return CFG.member === 25 && CFG.memberCoffee === 15 && calc(b).disc === d0 && b.memberPct === 20 && calc(nb).disc > 0;
});

await T('agent : e-mail enregistré et lien de suivi', () => {
  setRole('owner'); const id = Object.keys(S.agents)[0];
  agentModal(id); document.getElementById('age').value = 'Agent@Test.com'; saveAgent(id);
  agentLink(id); const v = document.querySelector('#modal input').value; closeModal();
  const a = S.agents[id];
  return a.email === 'agent@test.com' && a.portalKey.length === 36 && v.includes('/agent.html?a=' + encodeURIComponent(id) + '&k=' + a.portalKey) && a.pct >= 0;
});

await T('problème signalé par un agent → Centre d\'actions', () => {
  setRole('owner'); const b = S.bookings.find((x) => x.agentId && isToday(x));
  b.agentProblem = { note: 'client malade', at: '11:00', open: true, by: 'X' };
  const a = alerts().find((x) => /Problème signalé par l'agent/.test(x.t)); agentProbDone(b.id);
  [...document.querySelectorAll('#modal button')].find((x) => /Marquer traité/.test(x.textContent)).click();
  return !!a && b.agentProblem.open === false;
});

await T('booking sans activité : blocage « Activité »', () => {
  const b = mkB({ id: 'gc-x', num: 'GC-1', client: 'Agenda', items: {}, safari: {}, time: '18:00' }); return blockers(b).some((x) => x.k === 'act');
});

await T('navigation : Tâches pour Direction et Manager, pas pour la réception', () => ROLES.owner.nav.includes('tasks') && ROLES.manager.nav.includes('tasks') && !ROLES.reception.nav.includes('tasks'));

for (const r of res) console.log(r.join(' · '));
console.log('erreurs JS :', errs.length ? errs : 'aucune');
console.log(res.filter((r) => r[0] !== 'OK ').length ? 'ÉCHECS' : 'TOUT OK');
await br.close();
