import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from '../api/_lib/db.js';
import { runCalImport, dubaiParts } from '../api/_lib/gcalimport.js';
import { agentPortal } from '../api/_lib/agentportal.js';

const NOW = Date.parse('2026-12-19T08:00:00Z'); // 12:00 à Dubaï

const ev = (id, start, extra = {}) => ({ id, status: 'confirmed', summary: 'Ahmed · buggy 2 places', description: 'Tel +971 50 123 4567\n2 personnes', start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + 3600e3).toISOString() }, organizer: { email: 'wild@calendar.test' }, updated: new Date(NOW).toISOString(), ...extra });

function fakeCal(events) { const calls = []; return { calls, async list(p) { calls.push(p); return { items: events() } } }; }

test('heure de Dubaï', () => {
  assert.deepEqual(dubaiParts('2026-12-19T11:30:00Z'), { date: '2026-12-19', time: '15:30' });
});

test('import Google Agenda : création confirmée, agent reconnu par e-mail, pas de doublon, déplacement', async () => {
  let items = [
    ev('e1', '2026-12-19T11:30:00Z'),
    ev('e2', '2026-12-20T06:00:00Z', { summary: 'Sarah Lopez', organizer: { email: 'Agent.X@Mail.com' } }),
    ev('e3', '2026-12-21T00:00:00Z', { start: { date: '2026-12-21' }, end: { date: '2026-12-22' } }), // journée entière
    ev('e4', '2026-12-19T12:00:00Z', { creator: { email: 'robot@proj.iam.gserviceaccount.com' } }), // créé par l'appli
    ev('e5', '2026-12-19T13:00:00Z', { summary: 'Déjà dans l\'appli' }),
  ];
  const db = memDb({ doc: { config: {} }, agent: { ax: { id: 'ax', name: 'Agent X', pct: 30, email: 'agent.x@mail.com' } }, booking: { b5: { id: 'b5', num: 'WA-1', status: 'up', date: '2026-12-19', time: '17:00', calEventId: 'e5', history: [] } } });
  const cal = fakeCal(() => items);
  const d = { db, cal, now: () => NOW, claude: null };
  const r = await runCalImport(d);
  assert.equal(r.created, 2); assert.equal(r.ignored, 1);
  const bs = (await db.list('booking')).filter((b) => b.source === 'gcal');
  assert.equal(bs.length, 2);
  const a = bs.find((b) => b.gcalId === 'e1');
  assert.equal(a.status, 'up'); assert.equal(a.date, '2026-12-19'); assert.equal(a.time, '15:30');
  assert.equal(a.calEventId, 'e1'); assert.equal(a.client, 'Ahmed'); assert.equal(a.phone, '+971501234567');
  assert.match(a.num, /^GC-261219-/);
  const b = bs.find((x) => x.gcalId === 'e2');
  assert.equal(b.agentId, 'ax'); assert.equal(b.pct, 30); assert.equal(b.channel, 'Agent'); assert.equal(b.time, '10:00');
  // 2e passage : rien de neuf, updatedMin utilisé
  const r2 = await runCalImport(d);
  assert.equal(r2.created, 0); assert.ok(cal.calls[1].updatedMin);
  // l'événement e5 (créé par l'appli) est déplacé dans l'agenda → le booking suit
  items = [ev('e5', '2026-12-19T14:00:00Z')];
  const r3 = await runCalImport(d);
  assert.equal(r3.moved, 1);
  const m = await db.get('booking', 'b5'); assert.equal(m.time, '18:00');
  assert.match(m.history.at(-1).x, /Déplacé dans Google Agenda/);
});

test('portail agent : lecture sans montants, arrivé / problème, mauvaise clé refusée', async () => {
  const key = 'k'.repeat(36);
  const db = memDb({ doc: { config: {} }, agent: { ax: { id: 'ax', name: 'Agent X', pct: 30, portalKey: key }, ay: { id: 'ay', name: 'Y', portalKey: 'z'.repeat(36) } },
    booking: {
      b1: { id: 'b1', num: 'WA-1', status: 'up', agentId: 'ax', client: 'Ahmed', date: '2026-12-19', time: '15:00', items: { X32: 1 }, unit: { X32: 900 }, pays: [{ mode: 'agent', amount: 900 }], history: [] },
      b2: { id: 'b2', num: 'WA-2', status: 'up', agentId: 'ay', client: 'Autre', date: '2026-12-19', time: '16:00', items: {}, history: [] },
    } });
  const d = { db, now: () => NOW };
  const get = (k) => agentPortal({ method: 'GET', url: '/api/web-booking?agent=ax&k=' + k }, d);
  await assert.rejects(get('mauvaise-cle-xxxxxxxxxx'), /Lien invalide/);
  const r = await get(key);
  assert.equal(r.agent, 'Agent X'); assert.equal(r.bookings.length, 1);
  assert.equal(JSON.stringify(r).includes('900'), false); // aucun montant
  assert.equal(r.bookings[0].status.k, 'up');
  const post = (body) => agentPortal({ method: 'POST', url: '/api/web-booking?agent=1' }, { ...d, body: { agent: 'ax', k: key, ...body } });
  await assert.rejects(post({ id: 'b2', kind: 'arrived' }), /introuvable/);
  await post({ id: 'b1', kind: 'arrived' });
  let b = await db.get('booking', 'b1');
  assert.equal(b.arrivedAt, 12 * 60); assert.equal(b.arrivedDate, '2026-12-19');
  await assert.rejects(post({ id: 'b1', kind: 'problem' }), /Décris/);
  await post({ id: 'b1', kind: 'problem', note: 'Client bloqué dans les bouchons' });
  b = await db.get('booking', 'b1');
  assert.equal(b.agentProblem.open, true); assert.equal(b.agentSignals.length, 2);
  assert.equal((await get(key)).bookings[0].status.k, 'arrived');
});

test('événement réel saisi depuis un agenda en heure de Tunis : heure, modèle, quantité, durée, prix', async () => {
  const db = memDb({ doc: { config: {} } });
  const desc = 'Maverick R · 4 seats · 2 hours\n 2026-12-19 \n· 20:00 \n· 3 vehicle(s) \n· Transport: own way to the camp \n· −20% discount \nsandboarding \nTotal AED 8,640\n\nPayer déjà par lien 1728 AED';
  const e = { id: 'real1', status: 'confirmed', summary: '3 R4 seat  2 h tour', description: desc, start: { dateTime: '2026-12-19T20:00:00+01:00', timeZone: 'Africa/Tunis' }, end: { dateTime: '2026-12-19T21:00:00+01:00', timeZone: 'Africa/Tunis' }, organizer: { email: 'x@gmail.com' } };
  const d = { db, cal: { list: async () => ({ items: [e] }) }, now: () => NOW, claude: null };
  const r = await runCalImport(d);
  assert.equal(r.created, 1);
  const b = (await db.list('booking'))[0];
  assert.equal(b.time, '20:00'); assert.equal(b.date, '2026-12-19');
  assert.deepEqual(b.items, { MR4: 3 }); assert.equal(b.dur, 120); assert.equal(b.unit.MR4, 2880);
  assert.equal(b.phone, ''); assert.equal(b.client, 'Client à préciser');
});

test('WhatsApp : un message modifié par le client ne déclenche pas « écrivez en texte »', async () => {
  const { parseWebhook } = await import('../api/_lib/whatsapp.js');
  const r = parseWebhook({ entry: [{ changes: [{ value: { messages: [{ id: 'w1', from: '971501', type: 'edit', timestamp: '1', edit: { message: { type: 'text', text: { body: 'budget 300 AED' } } } }, { id: 'w2', from: '971501', type: 'revoke', timestamp: '1' }] } }] }] });
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].text, 'budget 300 AED');
});
