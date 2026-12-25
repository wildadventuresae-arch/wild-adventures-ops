// Agent IA WhatsApp : appel de l'API Claude (sorties JSON), contrôle des prix, messages rapprochés, simulateur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { memDb } from '../api/_lib/db.js';
import { makeClaude, normDecision, cleanReply } from '../api/_lib/claude.js';
import { handleIncoming, think, simulate, markHumanFromEcho, markAiError } from '../api/_lib/agent.js';
import { withDefaults, aiActive } from '../api/_lib/catalog.js';
import { amounts, checkAmounts } from '../api/_lib/guard.js';

const NOW = Date.parse('2026-12-26T10:00:00Z'); // 14:00 à Dubaï
const cat = withDefaults({});
const msg = (from, text, o = {}) => ({ id: crypto.randomUUID(), from, name: 'Anna', type: 'text', text, ts: NOW, ...o });
const dec = (o = {}) => ({ intent: 'question', language: 'en', reply: 'Hello!', missing: [], needs_human: false, ...o });

function deps(answers = [], seed = {}) {
  const sent = [];
  const calls = [];
  const db = memDb({ doc: { config: { CFG: { aiOn: true, aiV: 2, ownerWa: '+971 50 999 0000' } } }, ...seed });
  const d = {
    db, now: () => NOW,
    wa: { sendText: async (to, text) => { sent.push({ to, text }); return 'wamid.out' + sent.length; } },
    claude: { decide: async (ctx, opt = {}) => { calls.push({ ctx, opt }); const a = answers.shift(); assert.ok(a, 'réponse IA attendue'); if (typeof a === 'function') return a(ctx, opt); return structuredClone(a); } },
  };
  return { d, db, sent, calls };
}

/* ---------- Appel de l'API ---------- */
function fakeApi(replies) {
  const reqs = [];
  const fetchImpl = async (url, o) => {
    reqs.push(JSON.parse(o.body));
    const r = replies.shift();
    return { ok: (r.status || 200) < 300, status: r.status || 200, json: async () => r.body };
  };
  return { reqs, fetchImpl };
}
const apiText = (obj, extra = {}) => ({ body: { model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1900, output_tokens: 120 }, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(obj) }], ...extra } });
const ctx0 = (o = {}) => ({ role: 'client', name: 'Anna', cat, history: [{ r: 'user', t: 'Hi' }], text: 'Hi', today: '2026-12-26', time: '14:00', weekday: 'Saturday', ...o });

test('API Claude : sortie JSON par schéma, sans appel d\'outil forcé (refusé par les modèles 5.5), modèle rapide, effort bas', async () => {
  const { reqs, fetchImpl } = fakeApi([apiText({ language: 'FR', reply: 'Bonjour ! Le **Maverick R** est à 1,800 AED.', intent: 'question', needs_human: false, missing: [], booking: null })]);
  const c = makeClaude({ apiKey: 'k', fetchImpl });
  const r = await c.decide(ctx0());
  const q = reqs[0];
  assert.equal(q.model, 'claude-haiku-5-5');
  assert.equal(q.tools, undefined);
  assert.equal(q.tool_choice, undefined);
  assert.equal(q.temperature, undefined); // refusé par l'API sur ces modèles
  assert.equal(q.output_config.effort, 'low');
  assert.equal(q.output_config.format.type, 'json_schema');
  assert.equal(q.thinking, undefined);
  assert.equal(q.messages.at(-1).role, 'user');
  // Schéma strict : aucun champ optionnel (limite de 24 sur ces modèles), additionalProperties false partout.
  const walk = (s) => {
    if (s.anyOf) return s.anyOf.forEach(walk);
    if (s.type === 'object') { assert.equal(s.additionalProperties, false); assert.deepEqual(s.required, Object.keys(s.properties)); Object.values(s.properties).forEach(walk); }
    if (s.type === 'array') walk(s.items);
  };
  walk(q.output_config.format.schema);
  assert.deepEqual(Object.keys(q.output_config.format.schema.properties).slice(0, 2), ['language', 'reply']); // la réponse est écrite en premier
  assert.equal(r.language, 'fr');
  assert.equal(r.reply, 'Bonjour ! Le *Maverick R* est à 1,800 AED.'); // gras WhatsApp
  assert.equal(r.booking, undefined);
  assert.equal(r.meta.model, 'claude-haiku-5-5');
  assert.equal(r.meta.tokensOut, 120);
});

test('API Claude : consignes de langue et de prudence dans le message système, informations des Réglages incluses', async () => {
  const { reqs, fetchImpl } = fakeApi([apiText(dec({ booking: null }))]);
  const c = makeClaude({ apiKey: 'k', fetchImpl });
  const cat2 = withDefaults({ CFG: { aiInfo: 'Point de rendez-vous : station ADNOC Al Badayer. Acompte 200 AED.' } });
  await c.decide(ctx0({ cat: cat2, history: [{ r: 'user', t: 'Hi' }, { r: 'assistant', t: 'For 30 min it is 275 AED', by: 'team' }, { r: 'user', t: 'ok et en français ?' }] }));
  const sys = reqs[0].system;
  assert.match(sys, /LATEST message/);
  assert.match(sys, /change language during the conversation/);
  assert.match(sys, /Never offer, accept or hint at a discount/);
  assert.match(sys, /intent "ignore"/);
  assert.match(sys, /station ADNOC Al Badayer/);
  assert.match(sys, /X34: Maverick X3 Turbo/);
  assert.equal(reqs[0].messages[1].content, '[team] For 30 min it is 275 AED');
});

test('API Claude : forme interne de la décision (champs vides retirés, codes retrouvés, safari en objet, « ignore » = silence)', () => {
  const r = normDecision({
    language: 'en', reply: 'Noted!', intent: 'new_booking', needs_human: false, missing: ['time', 'x'],
    booking: { client_name: ' Karim ', client_phone: '', date: '2026-12-27', time: '9:30', duration_min: 30, items: [{ code: 'mr4', qty: 3, unit_price: 0 }, { code: 'ZZZ', qty: 1, unit_price: 0 }, { code: 'KTM', qty: 0, unit_price: 0 }], safari: [{ code: 'Adult', qty: 2 }, { code: 'adult', qty: 1 }], options: ['transport', 'nope'], demands: ['', 'birthday'], paid_to_agent: 0, notes: '' },
  }, cat);
  assert.deepEqual(r.booking, { client_name: 'Karim', date: '2026-12-27', time: '09:30', duration_min: 30, items: [{ code: 'MR4', qty: 3 }], safari: { adult: 3 }, options: ['transport'], demands: ['birthday'] });
  assert.deepEqual(r.missing, ['time']);
  const ig = normDecision({ language: 'ar', reply: 'salam', intent: 'ignore', needs_human: false, missing: [], booking: null }, cat);
  assert.equal(ig.reply, '');
  const empty = normDecision({ language: 'en', reply: 'Hi', intent: 'question', needs_human: false, missing: [], booking: { client_name: '', client_phone: '', date: '', time: '', duration_min: 0, items: [], safari: [], options: [], demands: [], paid_to_agent: 0, notes: '' } }, cat);
  assert.equal(empty.booking, undefined);
  assert.equal(cleanReply('# Titre\n[team] **Total** : __350 AED__\n\n\n\nok'), 'Titre\n[team] *Total* : _350 AED_\n\nok');
  assert.equal(cleanReply('[team] Bonjour'), 'Bonjour');
});

test('API Claude : nouvel essai sur surcharge, et sans « réflexion coupée » si le modèle la refuse ; erreur lisible sinon', async () => {
  const a = fakeApi([{ status: 529, body: { error: { message: 'Overloaded' } } }, apiText(dec({ booking: null }))]);
  const r = await makeClaude({ apiKey: 'k', fetchImpl: a.fetchImpl }).decide(ctx0());
  assert.equal(a.reqs.length, 2);
  assert.equal(r.reply, 'Hello!');
  const b = fakeApi([{ status: 400, body: { error: { message: 'thinking.type.disabled is not supported' } } }, apiText(dec({ booking: null }))]);
  await makeClaude({ apiKey: 'k', fetchImpl: b.fetchImpl }).decide(ctx0(), { think: 'off' });
  assert.deepEqual(b.reqs[0].thinking, { type: 'disabled' });
  assert.equal(b.reqs[1].thinking, undefined);
  const e = fakeApi([{ status: 400, body: { error: { message: 'output_config.effort: not supported' } } }, apiText(dec({ booking: null }))]);
  await makeClaude({ apiKey: 'k', fetchImpl: e.fetchImpl }).decide(ctx0());
  assert.equal(e.reqs[1].output_config.effort, undefined);
  assert.equal(e.reqs[1].output_config.format.type, 'json_schema');
  const nf = fakeApi([{ status: 404, body: { error: { message: 'model: claude-haiku-5-5' } } }, apiText(dec({ booking: null }))]);
  await makeClaude({ apiKey: 'k', fetchImpl: nf.fetchImpl }).decide(ctx0());
  assert.equal(nf.reqs[1].model, 'claude-sonnet-5-5');
  const c = fakeApi([{ status: 400, body: { error: { message: 'tool_choice: type "tool" and "any" are not supported for this model.' } } }]);
  await assert.rejects(makeClaude({ apiKey: 'k', fetchImpl: c.fetchImpl }).decide(ctx0()), /Claude: tool_choice/);
  const cut = fakeApi([{ body: { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"language":"en","reply":"Hel' }] } }]);
  await assert.rejects(makeClaude({ apiKey: 'k', fetchImpl: cut.fetchImpl }).decide(ctx0()), /réponse incomplète \(max_tokens\)/);
});

test('API Claude : lecture d\'e-mail / agenda par schéma, même forme qu\'avant', async () => {
  const { reqs, fetchImpl } = fakeApi([apiText({ kind: 'new_booking', source: 'getyourguide', ref: 'GYG123', client_name: 'Liu', client_phone: '', client_email: '', date: '2026-12-28', time: '16:00', duration_hours: 0.5, items: [{ code: 'ktm', qty: 2 }], safari: [{ code: 'vip', qty: 2 }], guests: 2, product_label: '', total_price: 1100, net_amount: 0, currency: 'AED', paid: true, pickup: '', language: 'en', notes: '' })]);
  const x = await makeClaude({ apiKey: 'k', fetchImpl }).readEmail({ cat, today: '2026-12-26', mail: { from: 'a@b.c', subject: 'Booking', date: '', text: 'x' } });
  assert.equal(reqs[0].output_config.effort, 'medium');
  assert.equal(reqs[0].tools, undefined);
  assert.deepEqual(x, { kind: 'new_booking', source: 'getyourguide', ref: 'GYG123', client_name: 'Liu', currency: 'AED', language: 'en', date: '2026-12-28', time: '16:00', duration_hours: 0.5, items: [{ code: 'KTM', qty: 2 }], safari: { vip: 2 }, guests: 2, total_price: 1100, paid: true });
});

/* ---------- Contrôle des prix ---------- */
test('contrôle des prix : montants du catalogue et totaux calculés acceptés, prix inventé refusé', () => {
  assert.deepEqual(amounts('3 × 1,800 AED = 5,400 AED'), [[1800], [5400]]);
  assert.deepEqual(amounts('السعر ٣٥٠ درهم'), [[350]]);
  assert.equal(checkAmounts('3 × 1,800 AED = 5,400 AED', { cat }).ok, true);
  assert.equal(checkAmounts('2 Maverick R 4p + transport: 4,100 AED', { cat, pseudo: { items: { MR4: 2 }, unit: { MR4: 1800 }, dur: 60, options: ['transport'] } }).ok, true);
  assert.deepEqual(checkAmounts('30 minutes: 275 AED', { cat }), { ok: false, bad: [275] });
  assert.equal(checkAmounts('30 minutes: 275 AED', { cat, texts: ['For 30 min we have it morning 275 AED'] }).ok, true); // déjà dit par l'équipe
  assert.equal(checkAmounts('Special price for you: 1,500 AED instead of 1,800 AED', { cat }).ok, true); // 1 500 est un prix du catalogue : la règle « pas de remise » est dans la consigne
  assert.equal(checkAmounts('Sans montant, à demain 16:00 !', { cat }).ok, true);
});

test('contrôle des prix : second passage plus appliqué, puis réponse retenue et conversation « À traiter »', async () => {
  const ok = deps([dec({ reply: 'KTM 30 min is 275 AED' }), dec({ reply: 'KTM is 550 AED for 1 hour. For 30 minutes the team will confirm the price.' })]);
  const r1 = await think(ctx0({ history: [{ r: 'user', t: 'KTM 30 min price?' }], text: 'KTM 30 min price?' }), ok.d);
  assert.equal(ok.calls.length, 2);
  assert.equal(ok.calls[1].opt.effort, 'medium');
  assert.match(ok.calls[1].opt.note, /275 AED/);
  assert.equal(r1.reply, 'KTM is 550 AED for 1 hour. For 30 minutes the team will confirm the price.');
  assert.deepEqual(r1.guard, { ok: true, bad: [], passes: 2 });

  const ko = deps([dec({ reply: 'It is 275 AED' }), dec({ reply: 'It is 280 AED' })]);
  const r = await handleIncoming(msg('971501112233', 'KTM 30 min price?'), ko.d);
  assert.equal(ko.sent.length, 0); // rien n'est envoyé au client
  assert.equal(r.guard.ok, false);
  assert.equal((await ko.db.get('wa_conv', '971501112233')).needsHuman, true);
});

/* ---------- Conversation ---------- */
test('réponse envoyée avec son délai ; conversation personnelle : silence', async () => {
  const a = deps([dec({ language: 'ru', reply: 'Здравствуйте! Maverick R — 1,800 AED за час.' })]);
  const r = await handleIncoming(msg('79161234567', 'Сколько стоит багги?', { rx: Date.now() - 900 }), a.d);
  assert.equal(r.action, 'question');
  assert.equal(a.sent.length, 1);
  const out = (await a.db.list('wa_msg')).find((x) => x.dir === 'out');
  assert.equal(out.by, 'ai');
  assert.ok(out.ms >= 900 && out.ms < 5000, 'délai enregistré : ' + out.ms);
  assert.equal((await a.db.get('wa_conv', '79161234567')).lang, 'ru');

  const b = deps([dec({ intent: 'ignore', reply: '', language: 'fr' })]);
  const r2 = await handleIncoming(msg('21650000000', 't\'as reçu le virement mon frère ?'), b.d);
  assert.equal(r2.action, 'ignore');
  assert.equal(b.sent.length, 0);
  assert.equal(!!(await b.db.get('wa_conv', '21650000000')).needsHuman, false);
});

test('la langue suit le dernier message : l\'historique complet part à l\'IA, la langue de la conversation est mise à jour', async () => {
  const a = deps([dec({ language: 'en', reply: 'Hi! How can I help?' }), dec({ language: 'ar', reply: 'أهلاً! السعر 350 AED للشخص.' })]);
  await handleIncoming(msg('971502223344', 'Hi'), a.d);
  await handleIncoming(msg('971502223344', 'كم سعر السفاري؟'), a.d);
  assert.deepEqual(a.calls[1].ctx.history.map((h) => h.r), ['user', 'assistant', 'user']);
  assert.equal(a.calls[1].ctx.text, 'كم سعر السفاري؟');
  assert.equal((await a.db.get('wa_conv', '971502223344')).lang, 'ar');
  assert.equal(a.sent[1].text, 'أهلاً! السعر 350 AED للشخص.');
});

test('messages rapprochés : seul le dernier reçoit une réponse, avec les précédents dans l\'historique', async () => {
  const a = deps([]);
  const from = '971503334455';
  // Pendant que l'IA réfléchit au 1er message, le 2e arrive (il augmente le compteur de la conversation).
  a.d.claude.decide = async (ctx) => {
    a.calls.push({ ctx });
    if (a.calls.length === 1) { const c = await a.db.get('wa_conv', from); c.seq += 1; c.history.push({ r: 'user', t: 'for tomorrow' }); await a.db.put('wa_conv', from, c); }
    return dec({ reply: 'Reply ' + a.calls.length });
  };
  const r1 = await handleIncoming(msg(from, 'Hi, 2 buggies'), a.d);
  assert.equal(r1.action, 'superseded');
  assert.equal(a.sent.length, 0);
  const r2 = await handleIncoming(msg(from, 'how much?'), a.d);
  assert.equal(r2.action, 'question');
  assert.equal(a.sent.length, 1);
  assert.deepEqual(a.calls[1].ctx.history.map((h) => h.t), ['Hi, 2 buggies', 'for tomorrow', 'how much?']);
});

test('l\'équipe répond depuis le téléphone pendant que l\'IA réfléchit : l\'IA n\'envoie rien ; pause réglable ; message marqué « équipe »', async () => {
  const a = deps([], { doc: { config: { CFG: { aiOn: true, aiV: 2, aiPauseH: 2 } } } });
  const from = '971504445566';
  a.d.claude.decide = async () => { await markHumanFromEcho({ to: from, text: 'Hello, Mourad here' }, a.d); return dec({ reply: 'Bot reply' }); };
  const r = await handleIncoming(msg(from, 'Hi'), a.d);
  assert.equal(r.action, 'human_took_over');
  assert.equal(a.sent.length, 0);
  const conv = await a.db.get('wa_conv', from);
  assert.equal(conv.humanUntil, new Date(NOW + 2 * 3600e3).toISOString());
  assert.deepEqual(conv.history.at(-1), { r: 'assistant', t: 'Hello, Mourad here', by: 'team' });
  // tant que la pause dure, l'IA n'est même pas appelée
  a.d.claude.decide = async () => { throw new Error('ne doit pas être appelée'); };
  assert.equal((await handleIncoming(msg(from, 'ok thanks'), a.d)).action, 'logged');
});

test('note vocale : demande de texte une seule fois ; photo : rien n\'est envoyé ; numéro du responsable : jamais de réponse', async () => {
  const a = deps([]);
  const from = '971505556677';
  assert.equal((await handleIncoming(msg(from, '', { type: 'audio' }), a.d)).action, 'non_text');
  assert.equal((await handleIncoming(msg(from, '', { type: 'audio' }), a.d)).action, 'media_logged');
  assert.equal((await handleIncoming(msg(from, '', { type: 'image' }), a.d)).action, 'media_logged');
  assert.equal(a.sent.length, 1);
  assert.match(a.sent[0].text, /write your request as text/);
  const b = deps([]);
  assert.equal((await handleIncoming(msg('971509990000', 'combien de bookings aujourd\'hui ?'), b.d)).action, 'logged');
  assert.equal(b.sent.length, 0);
});

test('sortie de 30 minutes : durée et prix catalogue repris dans le brouillon', async () => {
  const cfg = { ACT: { ...cat.ACT, V8: { name: 'V8', short: 'V8', p: { 30: 1500, 60: 2000, 120: 3500 }, seats: 4, fleet: 'buggy', tier: 'Automatic' } }, CFG: { aiOn: true, aiV: 2 } };
  const a = deps([dec({ intent: 'new_booking', reply: 'Noted: V8 30 min, 1,500 AED. The team will confirm shortly.', booking: { client_name: 'Sam', date: '2026-12-27', time: '10:00', duration_min: 30, items: [{ code: 'V8', qty: 1 }] } })], { doc: { config: cfg } });
  const r = await handleIncoming(msg('971506667788', 'V8 30 min tomorrow 10am, Sam'), a.d);
  assert.equal(r.action, 'draft_created');
  const b = await a.db.get('booking', r.draftId);
  assert.equal(b.dur, 30);
  assert.equal(b.unit.V8, 1500);
  assert.equal(a.sent.length, 1);
});

test('panne de l\'IA : la conversation passe en « À traiter » et l\'erreur est gardée pour le diagnostic', async () => {
  const a = deps([]);
  a.d.claude.decide = async () => { throw new Error('Claude: Overloaded'); };
  const m = msg('971507778899', 'Hi');
  await assert.rejects(handleIncoming(m, a.d), /Overloaded/);
  await markAiError(m, new Error('Claude: Overloaded'), a.d);
  assert.equal((await a.db.get('wa_conv', '971507778899')).needsHuman, true);
  assert.match(await a.db.getSecret('wa_last_error'), /Overloaded/);
  assert.equal((await a.db.list('wa_msg')).length, 1); // le message du client est bien enregistré
});

test('mise en service : la case cochée avant la réparation ne vaut pas activation ; il faut l\'activer dans Réglages après un essai', async () => {
  assert.equal(aiActive({ aiOn: true }), false);
  assert.equal(aiActive({ aiOn: true, aiV: 2 }), true);
  assert.equal(aiActive({ aiOn: false, aiV: 2 }), false);
  const a = deps([], { doc: { config: { CFG: { aiOn: true } } } }); // configuration actuelle de l'appli en ligne
  a.d.claude.decide = async () => { throw new Error('ne doit pas être appelée'); };
  assert.equal((await handleIncoming(msg('971508889900', 'Hi'), a.d)).action, 'logged');
  assert.equal((await handleIncoming(msg('971508889900', '', { type: 'audio' }), a.d)).action, 'logged');
  assert.equal(a.sent.length, 0);
  assert.equal((await a.db.list('wa_msg')).length, 2); // les messages restent visibles dans l'appli
  const sim = await simulate({ text: 'Hi' }, { ...a.d, claude: { decide: async () => dec() } });
  assert.equal(sim.live, false);
  assert.equal(sim.reply, 'Hello!'); // le simulateur, lui, répond
});

/* ---------- Simulateur ---------- */
test('simulateur : même réflexion, total calculé par l\'appli, rien n\'est envoyé ni enregistré', async () => {
  const a = deps([dec({ intent: 'new_booking', language: 'fr', reply: 'C\'est noté Karim : 3 Maverick R 4p demain à 16:00, 3 × 1,800 AED = 5,400 AED. L\'équipe confirme très vite.', missing: [], booking: { client_name: 'Karim', date: '2026-12-27', time: '16:00', duration_min: 60, items: [{ code: 'MR4', qty: 3 }], options: [] } })]);
  const r = await simulate({ history: [{ r: 'user', t: 'Bonjour' }, { r: 'assistant', t: 'Bonjour ! Comment puis-je aider ?' }], text: '3 Maverick R 4 places demain 16h, je m\'appelle Karim' }, a.d);
  assert.equal(r.language, 'fr');
  assert.equal(r.summary.total, 5400);
  assert.equal(r.summary.label, 'Maverick R 4p ×3');
  assert.equal(r.summary.client, 'Karim');
  assert.equal(r.guard.ok, true);
  assert.equal(a.calls[0].ctx.history.length, 3);
  assert.equal(a.sent.length, 0);
  assert.equal((await a.db.list('wa_msg')).length, 0);
  assert.equal((await a.db.list('booking')).length, 0);
  assert.equal(await a.db.get('wa_conv', 'x'), null);
  // 2e tour : le brouillon simulé est renvoyé par l'appli et mis à jour
  a.d.claude.decide = async (ctx) => { assert.equal(ctx.draft.client, 'Karim'); return dec({ intent: 'update_booking', reply: 'Transport ajouté : 5,900 AED au total.', booking: { items: [{ code: 'MR4', qty: 3 }], options: ['transport'] } }); };
  const r2 = await simulate({ history: [], text: 'avec transport', draft: r.draft }, a.d);
  assert.equal(r2.summary.total, 5900);
  assert.equal(r2.guard.ok, true);
});
