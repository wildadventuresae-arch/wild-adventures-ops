// Agent IA WhatsApp : appel de l'API Claude (sorties JSON), contrôle des prix, messages rapprochés, simulateur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { memDb } from '../api/_lib/db.js';
import { makeClaude, normDecision, cleanReply } from '../api/_lib/claude.js';
import { handleIncoming, think, simulate, markHumanFromEcho, markAiError, runRelay, relayStatus, sendManual, UNREAD } from '../api/_lib/agent.js';
import { parseWebhook } from '../api/_lib/whatsapp.js';
import { withDefaults, aiActive } from '../api/_lib/catalog.js';
import { amounts, checkAmounts, arithmeticErrors, trustedPercents, promoUnits } from '../api/_lib/guard.js';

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
  assert.deepEqual(q.thinking, { type: 'disabled' }); // conversation : réflexion coupée (vitesse), le contrôle des prix veille
  assert.equal(q.messages.at(-1).role, 'user');
  // Schéma strict : aucun champ optionnel (limite de 24 sur ces modèles), additionalProperties false partout.
  const walk = (s) => {
    if (s.anyOf) return s.anyOf.forEach(walk);
    if (s.type === 'object') { assert.equal(s.additionalProperties, false); assert.deepEqual(s.required, Object.keys(s.properties)); Object.values(s.properties).forEach(walk); }
    if (s.type === 'array') walk(s.items);
  };
  walk(q.output_config.format.schema);
  assert.deepEqual(Object.keys(q.output_config.format.schema.properties).slice(0, 3), ['intent', 'language', 'reply']); // l'intention est décidée avant la réponse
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
  assert.match(sys, /intent "ignore" and reply ""/);
  assert.match(sys, /never the internal codes/);
  assert.match(sys, /Be SHORT\. Answer only what the customer asked/);
  assert.match(sys, /station ADNOC Al Badayer/);
  assert.match(sys, /X34: Maverick X3 Turbo/);
  assert.match(sys, /BUGGIES, 4 seats:\n- MR4: [^\n]+\n- X34: [^\n]+\n- SP4: /); // véhicules regroupés par type et nombre de places
  assert.match(sys, /QUADS:\n- GRZ: Grizzly 350cc · 2 pers\., 2 riders \(Automatic\) — 1h 350 AED, 2h 550 AED/);
  assert.match(sys, /DIRT BIKES:\n- KTM: /);
  assert.match(sys, /list EVERY vehicle of that group/);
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
  // total en plusieurs parties, sans booking : accepté si chaque partie est vérifiée et écrite dans la réponse
  assert.equal(checkAmounts('2 × 1,800 AED = 3,600 AED + transport 500 AED = 4,100 AED', { cat }).ok, true);
  assert.deepEqual(checkAmounts('2 × 1,800 AED = 3,600 AED + transport 500 AED = 4,200 AED', { cat }).bad, [4200]);
  assert.deepEqual(checkAmounts('Total 4,100 AED', { cat }).bad, [4100]); // les parties ne sont pas montrées : non vérifiable
  // calculs écrits : le résultat doit être juste, même s'il ressemble à un prix du catalogue
  assert.deepEqual(arithmeticErrors('3 × 1,800 AED = 5,400 AED'), []);
  assert.deepEqual(arithmeticErrors('3 × 1,800 AED = 5,600 AED'), [5600]);
  assert.deepEqual(arithmeticErrors('Для 4 взрослых: 4 × 350 = 1 400 AED'), []);
  assert.deepEqual(arithmeticErrors('2 x 1 200 AED = 2 600 AED'), [2600]);
  assert.deepEqual(arithmeticErrors('1,800 AED × 2 = 3,600 AED, à 16:00 demain'), []);
  assert.deepEqual(arithmeticErrors('Buggy 3,600 AED + transport 500 AED + GoPro 150 AED = 4,250 AED'), []);
  assert.deepEqual(arithmeticErrors('السعر: ٢ × ٥٥٠ = ١٬٢٠٠ AED'), [1200]);
  assert.deepEqual(checkAmounts('2 quads: 2 × 500 AED = 1,500 AED', { cat }).bad, [1500]); // 1 500 est un prix du catalogue, mais le calcul est faux
  assert.equal(checkAmounts('Rendez-vous à 16:00. 2 + 2 = 4 personnes, donc un 4 places.', { cat }).ok, true);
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
  // tant que l'équipe a la main, l'IA n'est pas appelée : le client est noté « en attente »
  a.d.claude.decide = async () => { throw new Error('ne doit pas être appelée'); };
  const w = await handleIncoming(msg(from, 'ok thanks'), a.d);
  assert.equal(w.action, 'waiting_team');
  assert.equal(w.relayAt, new Date(NOW + 15 * 60e3).toISOString());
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

/* ---------- Relais : l'équipe a la main, le client reste sans réponse ---------- */
// Horloge réglable : on avance le temps de la conversation.
function clock(d) { let t = NOW; d.now = () => t; return (min) => { t += min * 60e3; }; }
const at = (min) => new Date(NOW + min * 60e3).toISOString();

test('relais : pendant que l\'équipe a la main l\'agent attend ; après 15 min sans réponse il répond et garde la main', async () => {
  const a = deps([]);
  const go = clock(a.d);
  const from = '971521110001';
  await handleIncoming(msg(from, 'Hi, price for a buggy?'), { ...a.d, claude: { decide: async () => dec({ reply: 'Hello! 1,800 AED per hour.' }) } });
  await markHumanFromEcho({ to: from, text: 'Hi, Mourad here. Which date?' }, a.d); // Mourad prend la conversation
  go(2);
  assert.equal((await handleIncoming(msg(from, 'Tomorrow at 4pm'), a.d)).action, 'waiting_team');
  go(3);
  assert.equal((await handleIncoming(msg(from, 'Is transport included?'), a.d)).action, 'waiting_team');
  let c = await a.db.get('wa_conv', from);
  assert.equal(c.waitSince, at(2)); // le compte à rebours part du premier message sans réponse
  go(9); // le client attend depuis 12 min : trop tôt
  const early = await runRelay(a.d);
  assert.equal(early.due, 0);
  assert.equal(a.sent.length, 1);
  go(3.5); // 15 min d'attente passées
  a.d.claude.decide = async (ctx, opt) => { a.calls.push({ ctx, opt }); return dec({ reply: 'Sorry for the wait! Transport is 500 AED return.' }); };
  const r = await runRelay(a.d, { by: 'cron' });
  assert.deepEqual([r.due, r.done], [1, 1]);
  assert.match(a.calls[0].opt.note, /has not answered the sender's last message\(s\) for 15 minutes/);
  assert.deepEqual(a.calls[0].ctx.history.slice(-3).map((h) => [h.r, h.by || '']), [['assistant', 'team'], ['user', ''], ['user', '']]);
  assert.equal(a.calls[0].ctx.text, 'Is transport included?');
  assert.equal(a.sent.at(-1).text, 'Sorry for the wait! Transport is 500 AED return.');
  c = await a.db.get('wa_conv', from);
  assert.equal(c.waitSince, null);
  assert.equal(c.humanUntil, null); // l'agent a pris la main
  const out = (await a.db.list('wa_msg')).filter((x) => x.by === 'ai').at(-1);
  assert.equal(out.relay, true);
  assert.equal(out.ms, undefined);
  // message suivant : réponse immédiate, sans nouvelle attente
  go(1);
  a.d.claude.decide = async () => dec({ reply: 'Yes, 16:00 works.' });
  assert.equal((await handleIncoming(msg(from, 'ok and 4pm is fine?'), a.d)).action, 'question');
  // l'équipe reprend : de nouveau 15 min de délai
  await markHumanFromEcho({ to: from, text: 'Booked for you' }, a.d);
  assert.equal((await handleIncoming(msg(from, 'thanks'), a.d)).action, 'waiting_team');
  // la minuterie a laissé une trace
  const st = await relayStatus(a.d);
  assert.equal(st.relayMin, 15);
  assert.equal(st.waiting, 1);
  assert.equal(st.lastBy, 'cron');
  assert.ok(st.cronAt);
});

test('relais : l\'équipe répond avant les 15 min, rien ne part ; réponse depuis l\'appli = même effet que depuis le téléphone', async () => {
  const a = deps([]);
  const go = clock(a.d);
  const from = '971521110002';
  await a.db.put('wa_conv', from, { id: from, phone: '+' + from, role: 'client', history: [{ r: 'user', t: 'Hi' }], stage: 'idle', humanUntil: at(300) });
  await handleIncoming(msg(from, 'Do you have quads?'), a.d);
  go(10);
  await sendManual('+' + from, 'Yes, 3 models.', 'Sara', a.d); // réponse depuis la messagerie de l'appli
  const c = await a.db.get('wa_conv', from);
  assert.equal(c.waitSince, null);
  assert.ok(!c.human);
  assert.equal(c.humanUntil, at(10 + 360));
  go(30);
  a.d.claude.decide = async () => { throw new Error('ne doit pas être appelée'); };
  assert.equal((await runRelay(a.d)).due, 0);
  assert.equal(a.sent.length, 1); // seulement la réponse de Sara
});

test('relais : deux passages en même temps, une seule réponse ; conversation « Prendre la main » et relais coupé : jamais', async () => {
  const a = deps([]);
  const go = clock(a.d);
  const from = '971521110003';
  await a.db.put('wa_conv', from, { id: from, phone: '+' + from, role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  await handleIncoming(msg(from, 'Price of the safari?'), a.d);
  go(16);
  let n = 0;
  a.d.claude.decide = async () => { n += 1; await new Promise((r) => setTimeout(r, 20)); return dec({ reply: 'Sorry for the wait: 350 AED per adult.' }); };
  const [r1, r2] = await Promise.all([runRelay(a.d), runRelay(a.d)]);
  assert.equal(n, 1);
  assert.equal(a.sent.length, 1);
  assert.equal(r1.done + r2.done, 1);
  assert.ok([...r1.results, ...r2.results].some((x) => x.action === 'pris ailleurs') || r1.due + r2.due === 1);

  // « Prendre la main » : pas d'attente notée, pas de relais
  const b = deps([]);
  const go2 = clock(b.d);
  await b.db.put('wa_conv', '971521110004', { id: '971521110004', phone: '+971521110004', role: 'client', history: [], stage: 'idle', human: true });
  assert.equal((await handleIncoming(msg('971521110004', 'salut frère'), b.d)).action, 'logged');
  go2(60);
  assert.equal((await runRelay(b.d)).due, 0);

  // relais réglé sur « jamais »
  const c = deps([], { doc: { config: { CFG: { aiOn: true, aiV: 2, aiRelayMin: 0 } } } });
  const go3 = clock(c.d);
  await c.db.put('wa_conv', '971521110005', { id: '971521110005', phone: '+971521110005', role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  const w = await handleIncoming(msg('971521110005', 'Hello?'), c.d);
  assert.deepEqual([w.action, w.relayAt], ['waiting_team', null]);
  go3(60);
  assert.equal((await runRelay(c.d)).skipped, 'relais inactif');
  assert.equal(c.sent.length, 0);
});

test('relais : le client réécrit pendant la réflexion, ou l\'équipe répond : rien ne part de travers', async () => {
  const a = deps([]);
  const go = clock(a.d);
  const from = '971521110006';
  await a.db.put('wa_conv', from, { id: from, phone: '+' + from, role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  await handleIncoming(msg(from, 'How much is the KTM?'), a.d);
  go(16);
  // 1) pendant la réflexion, le client envoie un autre message
  a.d.claude.decide = async () => { await handleIncoming(msg(from, 'for 2 hours'), a.d); return dec({ reply: 'KTM is 550 AED per hour.' }); };
  const r = await runRelay(a.d);
  assert.equal(r.results[0].action, 'superseded');
  assert.equal(a.sent.length, 0);
  assert.equal((await a.db.get('wa_conv', from)).waitSince, at(0)); // l'attente d'origine est gardée : relais au prochain passage
  // 2) passage suivant : réponse avec les deux messages
  a.d.claude.decide = async (ctx) => { assert.deepEqual(ctx.history.map((h) => h.t), ['How much is the KTM?', 'for 2 hours']); return dec({ reply: 'Sorry for the wait! KTM for 2 hours: 850 AED.' }); };
  assert.equal((await runRelay(a.d)).done, 1);
  assert.equal(a.sent.length, 1);

  // 3) l'équipe répond pendant la réflexion : l'agent s'efface
  const b = deps([]);
  const go2 = clock(b.d);
  const f2 = '971521110007';
  await b.db.put('wa_conv', f2, { id: f2, phone: '+' + f2, role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  await handleIncoming(msg(f2, 'Any availability tomorrow?'), b.d);
  go2(16);
  b.d.claude.decide = async () => { await markHumanFromEcho({ to: f2, text: 'Yes, 4pm is free' }, b.d); return dec({ reply: 'The team will confirm.' }); };
  const r2 = await runRelay(b.d);
  assert.equal(r2.results[0].action, 'human_took_over');
  assert.equal(b.sent.length, 0);
  assert.equal((await b.db.get('wa_conv', f2)).waitSince, null);
});

test('relais : photo seule ou simple « merci » : rien n\'est envoyé ; panne de l\'IA : nouveaux essais puis « À traiter »', async () => {
  const a = deps([]);
  const go = clock(a.d);
  const from = '971521110008';
  await a.db.put('wa_conv', from, { id: from, phone: '+' + from, role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  assert.equal((await handleIncoming(msg(from, '', { type: 'image' }), a.d)).action, 'waiting_team');
  assert.equal((await a.db.get('wa_conv', from)).waitSince, undefined); // une photo ne lance pas le compte à rebours
  await handleIncoming(msg(from, 'thanks!'), a.d);
  go(16);
  a.d.claude.decide = async () => dec({ intent: 'ignore', reply: '' });
  const r = await runRelay(a.d);
  assert.deepEqual([r.due, r.done, r.results[0].action], [1, 0, 'ignore']);
  assert.equal(a.sent.length, 0);
  const c = await a.db.get('wa_conv', from);
  assert.equal(c.waitSince, null);
  assert.equal(c.humanUntil, at(300)); // l'équipe garde la main

  const b = deps([]);
  const go2 = clock(b.d);
  const f2 = '971521110009';
  await b.db.put('wa_conv', f2, { id: f2, phone: '+' + f2, role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  await handleIncoming(msg(f2, 'Hello, any news?'), b.d);
  go2(16);
  b.d.claude.decide = async () => { throw new Error('Claude: Overloaded'); };
  for (let i = 1; i <= 3; i++) {
    const x = await runRelay(b.d);
    assert.equal(x.results[0].action, 'error');
    const cv = await b.db.get('wa_conv', f2);
    assert.deepEqual([cv.relayTries, cv.waitSince, cv.relayLock, !!cv.needsHuman], [i, at(0), null, false]); // toujours en attente : nouvel essai au passage suivant
  }
  assert.equal((await runRelay(b.d)).results[0].action, 'abandon'); // trois échecs : l'équipe est prévenue
  const cv = await b.db.get('wa_conv', f2);
  assert.deepEqual([cv.waitSince, !!cv.needsHuman], [null, true]);
  assert.equal((await runRelay(b.d)).due, 0);

  // passage interrompu (fonction coupée en pleine réflexion) : la réservation expire et la conversation est reprise
  const c2 = deps([]);
  const go3 = clock(c2.d);
  const f3 = '971521110010';
  await c2.db.put('wa_conv', f3, { id: f3, phone: '+' + f3, role: 'client', history: [], stage: 'idle', humanUntil: at(300) });
  await handleIncoming(msg(f3, 'Hello?'), c2.d);
  go3(16);
  const stuck = await c2.db.get('wa_conv', f3);
  await c2.db.put('wa_conv', f3, { ...stuck, relayLock: at(16), relayTries: 1 }); // réservée par un passage qui n'a jamais fini
  c2.d.claude.decide = async () => dec({ reply: 'Sorry for the wait! How can I help?' });
  assert.equal((await runRelay(c2.d)).due, 0); // réservation récente : on n'y touche pas
  go3(2);
  assert.equal((await runRelay(c2.d)).done, 1);
  assert.equal(c2.sent.length, 1);
});

test('base : écriture conditionnelle (réservation d\'une fiche)', async () => {
  const db = memDb({ wa_conv: { x: { id: 'x', waitSince: 'A' } } });
  assert.equal(await db.swap('wa_conv', 'x', 'waitSince', 'B', { id: 'x', waitSince: null }), false);
  assert.equal(await db.swap('wa_conv', 'x', 'waitSince', 'A', { id: 'x', waitSince: null }), true);
  assert.equal(await db.swap('wa_conv', 'x', 'waitSince', 'A', { id: 'x', waitSince: 'Z' }), false);
  assert.equal(await db.swap('wa_conv', 'x', 'waitSince', null, { id: 'x', waitSince: 'C' }), true);
  assert.equal((await db.get('wa_conv', 'x')).waitSince, 'C');
  assert.equal(await db.swap('wa_conv', 'absent', 'waitSince', null, {}), false);
  assert.equal((await db.list('wa_conv', { 'data->>waitSince': 'lte.D' })).length, 1);
  assert.equal((await memDb({ wa_conv: { y: { id: 'y' } } }).list('wa_conv', { 'data->>waitSince': 'lte.D' })).length, 0);
});

test('« Faire répondre l\'agent IA » : l\'équipe confie une conversation à l\'agent, sans attendre le délai', async () => {
  const a = deps([], { doc: { config: { CFG: { aiOn: true, aiV: 2, aiRelayMin: 0 } } } }); // même avec le relais automatique coupé
  const from = '971521110020';
  await a.db.put('wa_conv', from, { id: from, phone: '+' + from, role: 'client', name: 'Ahmed', history: [{ r: 'user', t: 'Hello how much is 1 hour dirt bike rental' }], stage: 'idle', human: true, seq: 1, lastInAt: at(-8) });
  await a.db.put('wa_conv', '971521110021', { id: '971521110021', phone: '+971521110021', role: 'client', history: [{ r: 'user', t: 'Hi' }], stage: 'idle', waitSince: at(-60) });
  a.d.claude.decide = async (ctx, opt) => { a.calls.push({ ctx, opt }); return dec({ reply: 'Hello! The KTM 450cc is 550 AED for 1 hour.' }); };
  const r = await runRelay(a.d, { by: 'app', only: '+971 52 111 0020', max: 1 });
  assert.deepEqual([r.due, r.done, r.results[0].action], [1, 1, 'question']);
  assert.equal(a.sent.length, 1);
  assert.equal(a.sent[0].to, '+' + from);
  assert.equal(a.calls[0].ctx.name, 'Ahmed');
  const c = await a.db.get('wa_conv', from);
  assert.deepEqual([c.human, c.waitSince, c.relayLock, c.humanUntil], [false, null, null, null]); // l'agent garde la main ensuite
  assert.equal((await a.db.get('wa_conv', '971521110021')).waitSince, at(-60)); // les autres conversations ne sont pas touchées
  // agent non activé : rien ne part
  const b = deps([], { doc: { config: { CFG: { aiOn: true } } } });
  await b.db.put('wa_conv', from, { id: from, phone: '+' + from, role: 'client', history: [{ r: 'user', t: 'Hi' }], stage: 'idle' });
  const r2 = await runRelay(b.d, { only: from });
  assert.equal(r2.skipped, 'agent IA non activé');
  assert.equal(b.sent.length, 0);
});

test('promotion officielle (écrite par l\'équipe) : prix réduit accepté et repris dans le brouillon ; remise demandée par le client : jamais', async () => {
  assert.deepEqual(trustedPercents(['Promotion du matin : −20 % sur les sorties avant 11 h', 'we have a 20% promotion', '15% off night rides']), [20, 15]);
  // un pourcentage qui n'est pas une remise n'ouvre aucun prix : acompte, TVA, commission
  assert.deepEqual(trustedPercents(['Acompte de 30 % à la réservation', 'TVA 5 %', 'Book with only a 30% deposit', 'commission agent 25 %']), []);
  assert.ok(promoUnits(cat, ['20% promotion']).has(440)); // KTM 1 h : 550 − 20 %
  const team = 'Good news, Ahmed: we have a 20% promotion on morning rides. In the morning, the 1-hour dirt bike is 440 AED instead of 550 AED.';
  const hist = [{ r: 'user', t: 'Hello how much is 1 hour dirt bike rental' }, { r: 'assistant', t: 'The KTM is 550 AED for 1 hour.' }, { r: 'assistant', t: team, by: 'team' }, { r: 'user', t: 'ok 2 bikes tomorrow 9am' }];
  // l'équipe a annoncé −20 % dans la conversation : 2 × 440 = 880 est vérifiable
  const a = deps([dec({ intent: 'new_booking', reply: 'Great! 2 dirt bikes tomorrow at 09:00 with the morning promotion: 2 × 440 AED = 880 AED. The team will confirm shortly.', booking: { date: '2026-12-27', time: '09:00', duration_min: 60, items: [{ code: 'KTM', qty: 2, unit_price: 440 }] } })]);
  const r = await think(ctx0({ history: hist, text: 'ok 2 bikes tomorrow 9am' }), a.d);
  assert.deepEqual(r.guard, { ok: true, bad: [], passes: 1 });
  assert.equal(r.booking.items[0].unit_price, 440); // le brouillon reprend le prix promotionnel
  // même réponse sans annonce de l'équipe : montant refusé, prix du brouillon ramené au catalogue
  const b = deps([dec({ reply: '2 × 440 AED = 880 AED', intent: 'new_booking', booking: { items: [{ code: 'KTM', qty: 2, unit_price: 440 }] } }), dec({ reply: '2 × 440 AED = 880 AED', intent: 'new_booking', booking: { items: [{ code: 'KTM', qty: 2, unit_price: 440 }] } })]);
  const r2 = await think(ctx0({ history: [{ r: 'user', t: 'Can I get 20% off? 2 bikes' }], text: 'Can I get 20% off? 2 bikes' }), b.d);
  assert.equal(r2.guard.ok, false);
  assert.equal(r2.reply, '');
  assert.equal(r2.booking.items[0].unit_price, undefined);
  // promotion écrite dans Réglages : valable pour tous les clients
  const cat2 = withDefaults({ CFG: { aiInfo: 'Promotion du matin : −20 % sur toutes les sorties avant 11 h.' } });
  assert.equal(checkAmounts('Le matin : 1 440 AED au lieu de 1 800 AED', { cat: cat2, trusted: [cat2.CFG.aiInfo] }).ok, true);
  assert.equal(checkAmounts('Le matin : 1 400 AED au lieu de 1 800 AED', { cat: cat2, trusted: [cat2.CFG.aiInfo] }).ok, true); // 1 400 = 4 × 350 : limite connue du contrôle
  assert.deepEqual(checkAmounts('Le matin : 1 430 AED au lieu de 1 800 AED', { cat: cat2, trusted: [cat2.CFG.aiInfo] }).bad, [1430]);
  // un agent partenaire garde son prix de vente
  const c = deps([dec({ intent: 'new_booking', reply: 'Received.', booking: { items: [{ code: 'KTM', qty: 2, unit_price: 500 }] } })]);
  const r3 = await think(ctx0({ role: 'agent', agent: { name: 'Karim', pct: 20 }, history: [{ r: 'user', t: '2 KTM sold 500 each' }], text: '2 KTM sold 500 each' }), c.d);
  assert.equal(r3.booking.items[0].unit_price, 500);
});

test('prix annoncé par l\'équipe dans la conversation : repris dans le brouillon quand l\'agent prend la suite', async () => {
  const hist = [{ r: 'user', t: 'price for the dirt bike 1 hour?' }, { r: 'assistant', t: 'For you it is 440 AED in the morning.', by: 'team' }, { r: 'user', t: 'ok tomorrow 8am, Ahmed' }];
  const a = deps([dec({ intent: 'new_booking', reply: 'Noted, Ahmed: 1 dirt bike tomorrow at 08:00 for 440 AED. The team will confirm shortly.', booking: { client_name: 'Ahmed', date: '2026-12-27', time: '08:00', duration_min: 60, items: [{ code: 'KTM', qty: 1, unit_price: 440 }] } })]);
  const r = await think(ctx0({ history: hist, text: 'ok tomorrow 8am, Ahmed' }), a.d);
  assert.equal(r.guard.ok, true);
  assert.equal(r.booking.items[0].unit_price, 440);
  // le même prix écrit par le client seulement : le brouillon reste au prix du catalogue
  const b = deps([dec({ intent: 'new_booking', reply: 'Noted.', booking: { items: [{ code: 'KTM', qty: 1, unit_price: 440 }] } })]);
  const r2 = await think(ctx0({ history: [{ r: 'user', t: 'I want it for 440 AED' }], text: 'I want it for 440 AED' }), b.d);
  assert.equal(r2.booking.items[0].unit_price, undefined);
});

test('message reçu sans contenu lisible (premier message d\'un numéro) : signalé dans l\'appli, l\'agent demande de le renvoyer une seule fois', async () => {
  const hook = (m) => ({ entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: '966500001111', profile: { name: 'Saud' } }], messages: [m] } }] }] });
  const un = { from: '966500001111', id: 'wamid.X1', timestamp: '1798238958', type: 'unsupported', errors: [{ code: 131060, title: 'This message is currently unavailable.', message: 'This message is currently unavailable.' }] };
  const p = parseWebhook(hook(un));
  assert.equal(p.messages.length, 1);
  assert.deepEqual([p.messages[0].type, p.messages[0].text, p.messages[0].id, p.messages[0].name], ['unavailable', '', 'wamid.X1:u', 'Saud']);
  assert.deepEqual(p.fields, ['messages']);
  // un type simplement non géré (sondage, autocollant…) reste ignoré, mais laisse une trace
  const q = parseWebhook(hook({ from: '966500001111', id: 'wamid.X2', timestamp: '1798238958', type: 'unsupported', errors: [{ code: 131051, title: 'Message type unknown' }], unsupported: { type: 'pin' } }));
  assert.equal(q.messages.length, 0);
  assert.deepEqual(q.skipped, ['unsupported:131051:pin']);
  assert.deepEqual(parseWebhook(hook({ from: '966500001111', id: 'wamid.X3', type: 'reaction', reaction: { emoji: '👍' } })).skipped, ['reaction']);

  const { d, db, sent, calls } = deps([dec({ reply: 'Our private night safari is 1,500 AED per car.' })]);
  const r1 = await handleIncoming(p.messages[0], d);
  assert.equal(r1.action, 'asked_again');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /send it again/);
  assert.equal(calls.length, 0); // rien à comprendre : l'IA n'est pas appelée
  const conv = await db.get('wa_conv', '966500001111');
  assert.equal(conv.name, 'Saud');
  assert.equal(conv.history[0].t, '[unavailable]');
  const log = (await db.list('wa_msg')).find((m) => m.dir === 'in');
  assert.equal(log.text, UNREAD);
  // le webhook est rejoué par Meta : pas de second envoi ; un autre message illisible dans la demi-journée : pas de second envoi non plus
  assert.equal((await handleIncoming(p.messages[0], d)).action, 'duplicate');
  assert.equal((await handleIncoming({ ...p.messages[0], id: 'wamid.X9:u' }, d)).action, 'media_logged');
  assert.equal(sent.length, 1);
  // le client renvoie son message : il est lisible, l'agent répond normalement
  const r3 = await handleIncoming(msg('966500001111', 'Hello, want to book private night desert safari what\'s the price', { name: 'Saud' }), d);
  assert.equal(r3.replied, true);
  assert.equal(sent.length, 2);
  assert.ok(calls[0].ctx.history.some((h) => h.t === '[unavailable]'));
  // si Meta livre plus tard le vrai contenu sous le même identifiant, il n'est pas pris pour un doublon
  const real = parseWebhook(hook({ from: '966500001111', id: 'wamid.X1', timestamp: '1798238999', type: 'text', text: { body: 'Hello' } })).messages[0];
  assert.equal(real.id, 'wamid.X1');
  assert.equal(await db.get('wa_msg', 'wamid.X1'), null);

  // conversation réservée à l'équipe, ou agent non activé : le message est noté, rien ne part
  const b = deps([], { wa_conv: { '966500001111': { id: '966500001111', phone: '+966500001111', role: 'client', human: true, history: [] } } });
  assert.equal((await handleIncoming(p.messages[0], b.d)).action, 'logged');
  assert.equal(b.sent.length, 0);
  assert.equal((await b.db.get('wa_conv', '966500001111')).lastText, UNREAD);
  // l'équipe a la main : rien ne part, et pas de relais sur un message qu'on ne peut pas lire
  const c = deps([], { wa_conv: { '966500001111': { id: '966500001111', phone: '+966500001111', role: 'client', humanUntil: new Date(NOW + 3600e3).toISOString(), history: [] } } });
  const r5 = await handleIncoming(p.messages[0], c.d);
  assert.equal(r5.action, 'waiting_team');
  assert.equal(r5.relayAt, null);
  assert.equal(c.sent.length, 0);
});

test('catalogue : toutes les durées vendues partent à l\'agent (45 min, 1 h 30) et entrent dans un brouillon', async () => {
  const cat2 = withDefaults({ ACT: { ...cat.ACT, KTM: { ...cat.ACT.KTM, p: { 30: 275, 60: 500, 90: 750, 120: 800 } }, V8: { name: 'V8 Sand Car 6.0 L · 4 places', short: 'V8', fleet: 'buggy', tier: 'VIP', seats: 4, p: { 30: 1075, 45: 1538, 60: 2000 } } } });
  const { reqs, fetchImpl } = fakeApi([apiText({ intent: 'question', language: 'en', reply: 'Hi', needs_human: false, missing: [], booking: null })]);
  await makeClaude({ apiKey: 'k', fetchImpl }).decide(ctx0({ cat: cat2 }));
  const sys = JSON.stringify(reqs[0].system);
  assert.match(sys, /30min 275 AED, 1h 500 AED, 1h30 750 AED, 2h 800 AED/);
  assert.match(sys, /30min 1075 AED, 45min 1538 AED, 1h 2000 AED/);
  assert.deepEqual(reqs[0].output_config.format.schema.properties.booking.anyOf.find((x) => x.type === 'object').properties.duration_min.enum, [0, 30, 45, 60, 90, 120]);
  assert.equal(normDecision({ intent: 'new_booking', language: 'en', reply: 'ok', needs_human: false, missing: [], booking: { duration_min: 90, items: [{ code: 'KTM', qty: 1, unit_price: 0 }], safari: [], options: [], demands: [] } }, cat2).booking.duration_min, 90);
  // 1 h 30 : prix du catalogue repris dans le brouillon ; « 2 × 750 = 1 500 » vérifiable
  const a = deps([dec({ intent: 'new_booking', reply: '2 dirt bikes for 1h30: 2 × 750 AED = 1,500 AED. The team will confirm shortly.', booking: { client_name: 'Anna', date: '2026-12-27', time: '16:00', duration_min: 90, items: [{ code: 'KTM', qty: 2 }] } })]);
  const r = await think(ctx0({ cat: cat2, history: [{ r: 'user', t: '2 KTM 1h30 tomorrow 4pm' }], text: '2 KTM 1h30 tomorrow 4pm' }), a.d);
  assert.equal(r.guard.ok, true);
});

test('promo matin et nuit calculée par l\'appli : −20 % si le départ est entre 6 h et 10 h ou entre 20 h et 3 h, plein tarif sinon', async () => {
  const { inPromo, rateOf } = await import('../api/_lib/catalog.js');
  const { applyBooking } = await import('../api/_lib/agent.js');
  assert.deepEqual(['05:59', '06:00', '10:00', '10:01', '19:59', '20:00', '23:59', '00:30', '02:59', '03:00', ''].map(inPromo), [false, true, true, false, false, true, true, true, true, false, false]);
  const c = withDefaults({ CFG: { promoPct: 20 } });
  assert.equal(rateOf(c, 'KTM', 60, '08:00'), 440);
  assert.equal(rateOf(c, 'KTM', 60, '15:00'), 550);
  assert.equal(rateOf(cat, 'KTM', 60, '08:00'), 550); // promotion non réglée : jamais
  const blank = () => ({ items: {}, unit: {}, safari: {}, sunit: {}, options: [], oprice: {}, gear: {}, demands: [], pays: [], dur: 60 });
  const b = applyBooking(blank(), { time: '21:00', duration_min: 120, items: [{ code: 'RAP', qty: 2 }] }, c);
  assert.equal(b.unit.RAP, 640); // 800 − 20 %
  applyBooking(b, { time: '15:00' }, c); assert.equal(b.unit.RAP, 800); // l'heure change : le prix suit
  applyBooking(b, { time: '07:00' }, c); assert.equal(b.unit.RAP, 640);
  assert.equal(applyBooking(blank(), { time: '21:00', items: [{ code: 'KTM', qty: 1, unit_price: 300 }] }, c).unit.KTM, 300); // prix spécial : pas touché
  // la réponse annonce le plein tarif alors que le départ est à 21 h : second passage avec le bon total
  const a = deps([dec({ intent: 'new_booking', reply: '2 Raptor for 2 hours at 21:00: 1,600 AED total.', booking: { time: '21:00', duration_min: 120, items: [{ code: 'RAP', qty: 2 }] } }),
    (ctx, opt) => { assert.match(opt.note, /1280 AED instead of 1600 AED/); return dec({ intent: 'new_booking', reply: 'With the night promotion: 2 × 640 AED = 1,280 AED.', booking: { time: '21:00', duration_min: 120, items: [{ code: 'RAP', qty: 2 }] } }); }]);
  const r = await think(ctx0({ cat: c, history: [{ r: 'user', t: '2 Raptor 2 hours at 9pm' }], text: '2 Raptor 2 hours at 9pm' }), a.d);
  assert.deepEqual(r.guard, { ok: true, bad: [], passes: 2 });
  assert.match(r.reply, /1,280 AED/);
  const { reqs, fetchImpl } = fakeApi([apiText({ intent: 'question', language: 'en', reply: 'Hi', needs_human: false, missing: [], booking: null })]);
  await makeClaude({ apiKey: 'k', fetchImpl }).decide(ctx0({ cat: c }));
  assert.match(JSON.stringify(reqs[0].system), /20% off the vehicle price/);
});
