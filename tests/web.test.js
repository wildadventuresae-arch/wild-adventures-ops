import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from '../api/_lib/db.js';
import { calc, withDefaults } from '../api/_lib/catalog.js';
import { handleWebEvent, bookingFromWeb, checkSecret, webId } from '../api/_lib/web.js';

const NOW = Date.parse('2026-12-01T06:00:00Z');
function deps() {
  const sent = [];
  const cal = { calls: [], async upsert(cat, b) { this.calls.push(['upsert', b.id]); return 'ev_' + b.id; }, async remove(id) { this.calls.push(['remove', id]); } };
  const wa = { send: async (to, text, o = {}) => { sent.push({ to, text, template: o.template?.name }); return { id: 'w' + sent.length, via: 'template' }; }, sendText: async (to, text) => { sent.push({ to, text }); return 'w' + sent.length; } };
  return { sent, cal, d: { db: memDb({ doc: { config: {} } }), now: () => NOW, wa, cal } };
}
const base = { ref: 'WA-AB12C', name: 'Ivan Petrov', phone: '+7 916 123 45 67', date: '2026-12-02', slot: '09:00', lang: 'ru' };

test('buggy du site : client direct, total identique, taxi en option, confirmation WhatsApp', async () => {
  const { d, sent, cal } = deps();
  const p = { ...base, event: 'created', planId: 'x3-turbo-2', planName: 'Maverick X3 Turbo · 2 seats', minutes: 60, vehicles: 2, payment: 'arrival', total: 2320, extras: [{ id: 'taxi', amount: 400 }], summary: 'X3 · …' };
  const r = await handleWebEvent(p, d);
  assert.equal(r.status, 'created');
  const b = await d.db.get('booking', webId(p.ref));
  assert.equal(b.source, 'website'); assert.equal(b.channel, 'Site web'); assert.equal(b.agentId, '');
  assert.deepEqual(b.items, { X32: 2 }); assert.equal(b.unit.X32, 960);
  assert.deepEqual(b.options, ['transport']); assert.equal(b.oprice.transport, 400);
  const c = calc(withDefaults({}), b);
  assert.equal(c.total, 2320); assert.equal(c.agentPart, 0);
  assert.deepEqual(cal.calls, [['upsert', b.id]]);
  assert.equal(sent.length, 1); assert.equal(sent[0].to, '+79161234567');
  assert.match(sent[0].text, /Ivan/);
  assert.equal((await d.db.list('client')).length, 1);
  // renvoi du même événement : rien en double
  assert.equal((await handleWebEvent(p, d)).status, 'exists');
  assert.equal(sent.length, 1);
});

test('paiement en ligne : pas de confirmation avant le paiement, puis payé sur le site', async () => {
  const { d, sent } = deps();
  await handleWebEvent({ ...base, event: 'created', planId: 'ktm-450', minutes: 60, vehicles: 1, payment: 'online', total: 523 }, d);
  assert.equal(sent.length, 0);
  let b = await d.db.get('booking', webId(base.ref));
  assert.match(b.notes, /en attente/); assert.deepEqual(b.gear, { KTM: [] });
  await handleWebEvent({ ref: base.ref, event: 'paid', total: 523 }, d);
  b = await d.db.get('booking', webId(base.ref));
  assert.equal(calc(withDefaults({}), b).rest, 0);
  assert.equal(b.pays[0].mode, 'site');
  assert.doesNotMatch(b.notes, /en attente/);
  assert.equal(sent.length, 1);
});

test('safari partagé : tarifs du site conservés ; annulation retire l\'agenda', async () => {
  const { d, cal } = deps();
  await handleWebEvent({ ...base, slot: '15:00–15:30 pickup', event: 'created', planId: 'evening-shared', guests: { adult: 2, child: 1 }, tierPrices: { adult: 350, child: 150 }, payment: 'arrival', total: 850 }, d);
  let b = await d.db.get('booking', webId(base.ref));
  assert.deepEqual(b.safari, { adult: 2, child: 1 });
  assert.equal(b.time, '15:00'); assert.match(b.notes, /15:00–15:30 pickup/);
  assert.equal(calc(withDefaults({}), b).total, 850);
  await handleWebEvent({ ref: base.ref, event: 'cancelled' }, d);
  b = await d.db.get('booking', webId(base.ref));
  assert.equal(b.status, 'cancelled');
  assert.deepEqual(cal.calls.at(-1), ['remove', 'ev_' + b.id]);
});

test('activité inconnue de l\'appli (V8) : brouillon à compléter, rien envoyé', async () => {
  const { d, sent } = deps();
  const r = await handleWebEvent({ ...base, event: 'created', planId: 'v8-sand-car', planName: 'V8 Sand Car', payment: 'arrival', total: 2000 }, d);
  assert.equal(r.status, 'draft'); assert.equal(sent.length, 0);
  const b = await d.db.get('booking', webId(base.ref));
  assert.match(b.notes, /V8 Sand Car/);
});

test('secret obligatoire', () => {
  delete process.env.WEB_BOOKING_SECRET;
  assert.equal(checkSecret('x'), false);
  process.env.WEB_BOOKING_SECRET = 'abc123';
  assert.equal(checkSecret('abc123'), true);
  assert.equal(checkSecret('abc124'), false);
});

test('clé Google : tolère les guillemets, refuse un contenu incomplet ; repli sur la clé déposée en base', async () => {
  const { parseAccount, loadServiceAccount } = await import('../api/_lib/calendar.js');
  const k = { type: 'service_account', client_email: 'r@x.iam.gserviceaccount.com', private_key: '-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----\\n' };
  assert.equal(parseAccount("'" + JSON.stringify(k) + "'").client_email, k.client_email);
  assert.throws(() => parseAccount('wild-ops-agenda-1234.json'), /JSON complet/);
  process.env.GOOGLE_SERVICE_ACCOUNT = 'abc123';
  const db = memDb();
  assert.equal(await loadServiceAccount(db), null);
  await db.putSecret('google_service_account', JSON.stringify(k));
  assert.equal((await loadServiceAccount(db)).client_email, k.client_email);
  delete process.env.GOOGLE_SERVICE_ACCOUNT;
});

test('le client écrit sa référence depuis la page du site : confirmation envoyée tout de suite, même sans agent IA', async () => {
  const { handleIncoming } = await import('../api/_lib/agent.js');
  const { d, sent } = deps();
  await handleWebEvent({ ...base, event: 'created', planId: 'ktm-450', minutes: 60, vehicles: 1, payment: 'online', total: 523 }, d);
  assert.equal(sent.length, 0);
  const r = await handleIncoming({ id: 'm1', from: '79161234567', name: 'Ivan', type: 'text', text: 'Hi Wild Adventures, about my booking wa-ab12c.', ts: NOW }, d);
  assert.equal(r.action, 'web_confirm');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Ivan/);
  assert.match(sent[0].text, /Wild Adventures/);
});

test('QR code d\'accueil : message de bienvenue et arrivée notée sur le booking du jour', async () => {
  const { handleIncoming } = await import('../api/_lib/agent.js');
  const { d, sent } = deps();
  await handleWebEvent({ ...base, date: '2026-12-01', event: 'created', planId: 'grizzly-350', minutes: 60, vehicles: 1, payment: 'arrival', total: 350 }, d);
  sent.length = 0;
  const r = await handleIncoming({ id: 'm2', from: '79161234567', name: 'Ivan', type: 'text', text: "Hi Wild Adventures! I'm at the camp 🏜️ (check-in)", ts: NOW }, d);
  assert.equal(r.action, 'checkin');
  assert.match(sent[0].text, /Welcome to Wild Adventures/);
  const b = await d.db.get('booking', webId(base.ref));
  assert.match(b.history.at(-1).x, /QR code/);
});

test('sans clé Anthropic, un message normal est seulement enregistré (pas d\'erreur)', async () => {
  const { handleIncoming } = await import('../api/_lib/agent.js');
  const { d, sent } = deps();
  const r = await handleIncoming({ id: 'm3', from: '971500000001', name: 'Sam', type: 'text', text: 'Hello, price for a buggy?', ts: NOW }, d);
  assert.equal(r.action, 'logged'); assert.equal(sent.length, 0);
});
