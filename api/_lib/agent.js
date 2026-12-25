import { brand, bt } from './brand.js';
// Cœur de l'automatisation WhatsApp.
// deps = { db, wa, claude, cal, now() } : injectés pour pouvoir tout tester sans réseau.
import crypto from 'node:crypto';
import { withDefaults, calc, svcLabel, agentMsg, aed, digits, dubaiDate, dubaiTime, fmtLong, priceOf, aiActive, rateOf, promoPct } from './catalog.js';
import { tx, LANGS } from './texts.js';
import { TEMPLATE_NAMES } from './templates.js';
import { notifyAll } from './push.js';
import { checkAmounts, promoUnits, amounts } from './guard.js';

// Notification téléphone : jamais bloquante.
export const ping = (d, msg) => notifyAll(d.db, msg).catch((e) => console.error('push:', e.message));

const iso = (d) => new Date(d.now()).toISOString();
const uid = () => crypto.randomUUID();
const HISTORY = 16;
// Qui a la main dans une conversation ?
// - L'équipe répond (téléphone ou appli) : elle garde la main PAUSE_H heures (réglable : CFG.aiPauseH).
// - Pendant ce temps, l'agent IA attend. Si le client reste RELAY_MIN minutes sans réponse de l'équipe (réglable : CFG.aiRelayMin,
//   0 = jamais), l'agent prend le relais et garde la main jusqu'à la prochaine réponse de l'équipe.
// - « Prendre la main » dans l'appli (conv.human) : l'agent ne répond jamais dans cette conversation.
const PAUSE_H = 6;
const RELAY_MIN = 15;
export const pauseHours = (cfg) => (+cfg?.aiPauseH > 0 ? +cfg.aiPauseH : PAUSE_H);
export const relayMinutes = (cfg) => (cfg?.aiRelayMin === 0 || cfg?.aiRelayMin === '0' ? 0 : +cfg?.aiRelayMin > 0 ? +cfg.aiRelayMin : RELAY_MIN);
const teamHand = (conv, d) => !!(conv.humanUntil && conv.humanUntil > iso(d));

export async function loadCat(db) { return withDefaults(await db.get('doc', 'config')); }
async function agentsMap(db) { return Object.fromEntries((await db.list('agent')).map((a) => [a.id, a])); }
async function findClient(db, phone) { const d = digits(phone); return d ? (await db.list('client')).find((c) => digits(c.phone) === d) || null : null; }
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

async function logMsg(db, d, { phone, dir, text, by, waId, via, extra }) {
  const id = waId || uid();
  await db.put('wa_msg', id, { id, phone: digits(phone), dir, text, by, via: via || '', at: iso(d), status: dir === 'out' ? 'sent' : 'received', ...(extra || {}) });
}

function newConv(phone) {
  return { id: digits(phone), phone: '+' + digits(phone), name: '', role: 'client', agentId: '', stage: 'idle', draftId: null, human: false, humanUntil: null, needsHuman: false, unread: 0, lang: '', history: [], lastAt: null, lastInAt: null, lastText: '' };
}
const pushHist = (conv, r, t, by) => { conv.history = [...(conv.history || []), by ? { r, t, by } : { r, t }].slice(-HISTORY); };

async function reply(d, conv, text, by = 'ai', extra) {
  const r = await d.wa.sendText(conv.phone, text);
  await logMsg(d.db, d, { phone: conv.phone, dir: 'out', text, by, waId: r || undefined, extra: typeof extra === 'function' ? extra() : extra });
  pushHist(conv, 'assistant', text);
  conv.lastAt = iso(d); conv.lastText = text;
}

// Message reçu sans contenu lisible par l'appli (voir parseWebhook) : libellé affiché à l'équipe.
export const UNREAD = '🔒 Message non lisible dans l’appli (à lire sur le téléphone)';

/* ---------- Message reçu ---------- */
// Référence de réservation du site (WA-XXXXX) ou message du QR code d'accueil (« check-in »).
export const REF_RE = /\bWA-[A-Z0-9]{4,12}\b/i;
export const CHECKIN_RE = /check[\s-]?in/i;

async function handleKeywords(m, conv, cat, d) {
  if (!m.text || !d.wa) return null;
  const db = d.db;
  const ref = (m.text.match(REF_RE) || [])[0];
  if (ref) {
    const b = await db.get('booking', 'web-' + ref.toUpperCase());
    if (!b || ['cancelled', 'noshow'].includes(b.status)) return null;
    const lang = LANGS.includes(b.lang) ? b.lang : conv.lang || 'en';
    conv.lang = conv.lang || lang;
    if (!conv.name && b.client) conv.name = b.client;
    const name = firstName(b.client) || '';
    let text;
    if (b.status === 'draft') text = tx(lang).received({ name, ref: ref.toUpperCase() });
    else {
      const c = calc(cat, b);
      text = tx(lang).confirm({ name, date: fmtLong(b.date, lang), time: b.time, activity: svcLabel(cat, b), options: (b.options || []).map((k) => cat.OPTIONS[k]?.[0]).join(', '), rest: c.rest, restTxt: aed(c.rest) });
    }
    await reply(d, conv, text, 'auto');
    b.history = b.history || [];
    b.history.push({ t: dubaiTime(d.now()), x: 'Confirmation WhatsApp envoyée (le client a écrit depuis la page du site)' });
    if (!b.phone) b.phone = '+' + digits(m.from);
    await db.put('booking', b.id, b);
    return { action: 'web_confirm', bookingId: b.id };
  }
  if (CHECKIN_RE.test(m.text) && m.text.toLowerCase().includes(brand().name.split(' ')[0].toLowerCase())) {
    const today = dubaiDate(d.now());
    const b = (await db.list('booking', { 'data->>date': 'eq.' + today })).find((x) => digits(x.phone) === digits(m.from) && !['cancelled', 'noshow', 'draft'].includes(x.status));
    if (b) {
      b.history = b.history || [];
      b.history.push({ t: dubaiTime(d.now()), x: 'Arrivée signalée par WhatsApp (QR code d\'accueil)' });
      await db.put('booking', b.id, b);
    }
    await reply(d, conv, tx(conv.lang || 'en').checkin({ name: firstName(b?.client || conv.name || m.name || '') }));
    return { action: 'checkin', bookingId: b?.id || null };
  }
  return null;
}

// Réflexion de l'agent IA + contrôle des prix. Aucun effet de bord : sert au webhook et au simulateur de l'appli.
export async function think(ctx, d, opt = {}) {
  const t0 = Date.now();
  const texts = [...(ctx.history || []).map((h) => h.t), ctx.text, ctx.cat.CFG?.aiInfo || '', ctx.draft ? JSON.stringify(ctx.draft) : ''];
  // Promotions officielles : ce que l'équipe a écrit (Réglages, ou message de l'équipe dans la conversation).
  const teamSaid = (ctx.history || []).filter((h) => h.by === 'team').map((h) => h.t);
  const trusted = [ctx.cat.CFG?.aiInfo || '', ...teamSaid];
  const promo = promoUnits(ctx.cat, trusted);
  for (const t of teamSaid) for (const alts of amounts(t)) for (const n of alts) if (n > 0) promo.add(n); // prix annoncé par l'équipe dans cette conversation
  // Client direct : un prix par véhicule différent du catalogue n'est gardé que s'il vient d'une promotion officielle ou de l'équipe.
  const tidy = (res) => { if (ctx.role !== 'agent') for (const it of res.booking?.items || []) if (it.unit_price && !promo.has(it.unit_price)) delete it.unit_price; return res; };
  const check = (res) => checkAmounts(res.reply, { cat: ctx.cat, texts, trusted, pseudo: res.booking || ctx.draftFull ? applyBooking(structuredClone(ctx.draftFull || blankDraft()), res.booking || {}, ctx.cat) : null });
  // Promotion oubliée : le départ est dans un créneau à prix réduit, mais la réponse annonce le plein tarif.
  const promoMiss = (res) => {
    const bk = res.booking;
    if (ctx.role === 'agent' || !bk?.time || !promoPct(ctx.cat, bk.time)) return null;
    const ps = applyBooking(structuredClone(ctx.draftFull || blankDraft()), bk, ctx.cat);
    let full = 0, due = 0;
    for (const [k, q] of Object.entries(ps.items || {})) { const f = priceOf(ctx.cat, k, ps.dur); if (f == null) return null; full += f * q; due += (ps.unit?.[k] ?? f) * q; }
    const said = amounts(res.reply).flat();
    return full > 0 && due < full && said.includes(full) && !said.includes(due) ? { full, due, pct: promoPct(ctx.cat, bk.time) } : null;
  };
  let res = tidy(await d.claude.decide(ctx, opt));
  let g = check(res);
  let passes = 1;
  const pm = g.ok ? promoMiss(res) : null;
  if (pm) {
    passes = 2;
    const fix = `The start time is inside the promotion window, so the ${pm.pct}% promotion applies: the total is ${pm.due} AED instead of ${pm.full} AED. Rewrite your reply with the promotional price and say it is the morning/night promotion.`;
    res = tidy(await d.claude.decide(ctx, { ...opt, note: [opt.note, fix].filter(Boolean).join(' ') }));
    g = check(res);
  }
  if (!g.ok) { // montant inconnu du catalogue : second passage plus appliqué, puis blocage si le doute persiste
    passes += 1;
    const fix = `Your previous draft mentioned ${g.bad.map((n) => n + ' AED').join(', ')}, which is neither a catalog price nor a correct total. Recompute from the catalog (unit price × quantity), or leave the amount out and say the team will confirm the price.`;
    res = tidy(await d.claude.decide(ctx, { ...opt, effort: 'medium', think: 'adaptive', note: [opt.note, fix].filter(Boolean).join(' ') }));
    g = check(res);
    if (!g.ok) { res.blocked = res.reply; res.reply = ''; res.needs_human = true; }
  }
  res.guard = { ok: g.ok, bad: g.bad, passes };
  res.ms = Date.now() - t0;
  return res;
}

export async function handleIncoming(m, d) {
  const db = d.db;
  const rx = m.rx || Date.now(); // arrivée du webhook : sert à mesurer le délai de réponse
  const id = digits(m.from);
  // Une seule attente pour toutes les lectures : chaque aller-retour vers la base retarde la réponse.
  const [dup, cfg, conv0, agents] = await Promise.all([db.get('wa_msg', m.id), db.get('doc', 'config'), db.get('wa_conv', id), db.list('agent')]);
  if (dup) return { action: 'duplicate' }; // Meta peut renvoyer le même webhook
  const cat = withDefaults(cfg);
  const inText = m.text || `[${m.type}]`;
  const shown = m.type === 'unavailable' ? UNREAD : inText; // ce que l'équipe voit dans l'appli
  // Écritures lancées sans attendre (journal, conversation) : une erreur y est notée, jamais laissée sans gestionnaire.
  const pending = [];
  const bg = (p) => { pending.push(p.catch((e) => console.error('whatsapp, écriture en arrière-plan :', e.message))); };
  bg(logMsg(db, d, { phone: m.from, dir: 'in', text: m.type === 'edit' ? '✏️ ' + (m.text || '(message modifié)') : shown, by: 'contact', waId: m.id }));
  const done = async (out) => { await Promise.all(pending); return out; };
  try {
    const conv = conv0 || newConv(m.from);
    const agent = agents.find((a) => a.phone && digits(a.phone) === id) || null;
    conv.role = agent ? 'agent' : 'client';
    conv.agentId = agent ? agent.id : '';
    conv.name = agent ? agent.name : conv.name || m.name || '';
    conv.lastAt = conv.lastInAt = iso(d);
    conv.lastText = shown;
    conv.unread = (conv.unread || 0) + 1;
    conv.seq = (conv.seq || 0) + 1;
    const seq = conv.seq;
    pushHist(conv, 'user', inText);

    // Messages préparés (bouton de la page de confirmation du site, QR code d'accueil) : réponse automatique, même sans l'agent IA.
    const auto = await handleKeywords(m, conv, cat, d);
    if (auto) { await db.put('wa_conv', conv.id, conv); return done(auto); }

    // Message modifié par le client : on garde le nouveau texte, sans relancer de réponse (il a déjà eu la sienne)
    if (m.type === 'edit') { await db.put('wa_conv', conv.id, conv); return done({ action: 'edited' }); }

    const owner = digits(cat.CFG.ownerWa) && digits(cat.CFG.ownerWa) === id; // le responsable qui écrit à son propre numéro
    if (!aiActive(cat.CFG) || !d.claude || conv.human || owner) { await db.put('wa_conv', conv.id, conv); return done({ action: 'logged' }); }

    // L'équipe a la main : l'agent attend. Le compte à rebours du relais part du premier message resté sans réponse.
    if (teamHand(conv, d)) {
      const min = relayMinutes(cat.CFG);
      if (m.text && min > 0 && !conv.waitSince) conv.waitSince = iso(d);
      await db.put('wa_conv', conv.id, conv);
      return done({ action: 'waiting_team', relayAt: conv.waitSince && min > 0 ? new Date(Date.parse(conv.waitSince) + min * 60e3).toISOString() : null });
    }

    if (!m.text) {
      // Note vocale : l'agent demande un message écrit, une fois par demi-journée. Photo, document, position… : rien n'est envoyé.
      const asked = conv.askedTextAt && d.now() - Date.parse(conv.askedTextAt) < 12 * 3600e3;
      if (m.type === 'audio' && !asked) { conv.needsHuman = true; conv.askedTextAt = iso(d); await reply(d, conv, tx(conv.lang).textOnly()); }
      // Message arrivé sans contenu lisible : l'agent demande au client de le renvoyer, une fois par demi-journée (le suivant arrive lisible).
      const again = m.type === 'unavailable' && !(conv.askedAgainAt && d.now() - Date.parse(conv.askedAgainAt) < 12 * 3600e3);
      if (again) { conv.askedAgainAt = iso(d); await reply(d, conv, tx(conv.lang).again()); }
      await db.put('wa_conv', conv.id, conv);
      return done({ action: m.type === 'audio' && !asked ? 'non_text' : again ? 'asked_again' : 'media_logged' });
    }

    if (conv.role === 'client' && conv.stage === 'await_feedback' && conv.feedbackBookingId) {
      const r = await handleFeedback(m, conv, cat, d);
      await db.put('wa_conv', conv.id, conv);
      return done(r);
    }

    // La conversation est enregistrée tout de suite : un message qui suivrait de près la retrouve à jour.
    bg(db.put('wa_conv', conv.id, structuredClone(conv)));
    // Pendant la réflexion, le client a pu écrire un autre message, ou l'équipe répondre depuis le téléphone.
    const stop = (f) => ((f.seq || 0) > seq ? 'superseded' : f.human || teamHand(f, d) ? 'human_took_over' : null);
    return await aiAnswer(conv, m, { cat, agent, d, rx, pending, stop });
  } finally { await Promise.allSettled(pending); }
}

// Réponse de l'agent IA dans une conversation : réflexion, vérification que personne n'a écrit entre-temps, envoi, brouillon.
// stop(fiche relue) renvoie une action si la réponse ne doit plus partir. relay : l'agent prend le relais de l'équipe.
async function aiAnswer(conv, m, { cat, agent, d, rx, pending = [], stop, relay = false, note }) {
  const db = d.db;
  let draft = conv.draftId ? await db.get('booking', conv.draftId) : null;
  if (draft && draft.status !== 'draft') draft = null;
  const now = d.now();
  const res = await think({
    role: conv.role, agent, name: conv.name, cat, draft: draft && publicDraft(draft), draftFull: draft, history: conv.history, text: m.text,
    today: dubaiDate(now), time: dubaiTime(now), weekday: new Date(now + 4 * 3600e3).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
  }, d, note ? { note } : {});

  await Promise.all(pending.splice(0));
  const fresh = await db.get('wa_conv', conv.id);
  const halt = fresh && stop(fresh);
  if (halt) return { action: halt }; // « superseded » : le message suivant répondra, avec celui-ci dans l'historique
  if (fresh) conv = fresh;

  conv.lang = res.language || conv.lang || 'en';
  conv.waitSince = null; conv.relayLock = null; conv.relayTries = 0;
  if (relay && res.reply) { conv.humanUntil = null; conv.relayedAt = iso(d); } // l'agent garde la main jusqu'à la prochaine réponse de l'équipe
  let action = res.intent;
  // La réponse part tout de suite ; le brouillon de booking se prépare pendant l'envoi.
  let sendErr = null;
  const meta = () => (relay ? { relay: true, ai: res.meta?.ms ?? res.ms } : { ms: Date.now() - rx, ai: res.meta?.ms ?? res.ms, lag: m.ts ? Math.max(0, Date.now() - m.ts) : null });
  const sent = res.reply ? reply(d, conv, res.reply, 'ai', meta).catch((e) => { sendErr = e; }) : null;
  let isNew = false;
  if ((res.intent === 'new_booking' || res.intent === 'update_booking') && res.booking) {
    isNew = !draft;
    draft = await buildDraft(res.booking, draft, { conv, agent, m, cat, d, missing: res.missing || [] });
    await db.put('booking', draft.id, draft);
    conv.draftId = draft.id;
    conv.stage = draft.missing.length ? 'collecting' : 'pending_validation';
    action = isNew ? 'draft_created' : 'draft_updated';
  }
  if (res.intent === 'cancel_request' || res.needs_human) conv.needsHuman = true;
  await sent;
  await db.put('wa_conv', conv.id, conv);
  if (sendErr) throw sendErr; // l'envoi WhatsApp a échoué : signalé à l'appelant (conversation « À traiter »)
  if (isNew) await ping(d, { title: 'Booking WhatsApp à valider', body: `${draft.client || conv.name || draft.phone} · ${svcLabel(cat, draft)}${draft.date ? ' · ' + fmtLong(draft.date) : ''}`, url: '/#booking', tag: 'draft-' + draft.id });
  else if (res.blocked) await ping(d, { title: 'Agent IA : prix à vérifier', body: `${conv.name || conv.phone} · réponse retenue (montant hors catalogue)`, url: '/#whatsapp', tag: 'guard-' + conv.id });
  return { action, draftId: conv.draftId, missing: res.missing || [], ms: Date.now() - rx, guard: res.guard, replied: !!res.reply };
}

/* ---------- Relais : l'équipe a la main, mais le client attend depuis trop longtemps ---------- */
// Appelé chaque minute (minuterie de la base), à chaque message reçu et par l'appli ouverte. Plusieurs passages peuvent
// se croiser : chaque conversation est réservée par une écriture conditionnelle avant d'être traitée.
const ASK_NOTE = `A team member asked you to answer this conversation now. Answer what is still unanswered, using the whole conversation. If the last message needs no answer (thanks, ok, goodbye, an emoji) or is not a customer matter, send nothing: intent "ignore" and reply "".`;
const RELAY_NOTE = (min) => `The human team was handling this conversation but has not answered the sender's last message(s) for ${min} minutes, so you are taking over now. Answer what is still unanswered, using the whole conversation; a few words of apology for the wait are welcome. If the last message needs no answer (thanks, ok, goodbye, an emoji) or is not a customer matter, send nothing: intent "ignore" and reply "".`;

// only : numéro d'une conversation que l'équipe confie tout de suite à l'agent (bouton « Faire répondre l'agent IA »).
export async function runRelay(d, { max = 4, budgetMs = 20000, by = 'app', only = '' } = {}) {
  const t0 = Date.now();
  const db = d.db;
  const cat = await loadCat(db);
  const min = relayMinutes(cat.CFG);
  const tick = Promise.all([db.putSecret('wa_tick', JSON.stringify({ at: iso(d), by })), by === 'cron' ? db.putSecret('wa_tick_cron', iso(d)) : null]).catch(() => {});
  const out = { due: 0, done: 0, results: [] };
  if (!aiActive(cat.CFG) || !d.claude || !d.wa || (!(min > 0) && !only)) { await tick; return { ...out, skipped: aiActive(cat.CFG) ? 'relais inactif' : 'agent IA non activé' }; }
  const limit = new Date(d.now() - min * 60e3).toISOString();
  const stale = new Date(d.now() - 90e3).toISOString(); // une réservation de plus de 90 s vient d'un passage interrompu
  let due;
  if (only) { // demande de l'équipe pour une conversation précise : pas de délai, et « Prendre la main » est levé par cette demande
    const c = await db.get('wa_conv', digits(only));
    due = c && (!c.relayLock || c.relayLock < stale) ? [{ ...c, human: false, waitSince: c.waitSince || iso(d) }] : [];
  } else {
    due = (await db.list('wa_conv', { 'data->>waitSince': 'lte.' + limit }))
      .filter((c) => c.waitSince && (!c.relayLock || c.relayLock < stale))
      .sort((a, b) => a.waitSince.localeCompare(b.waitSince));
  }
  out.due = due.length;
  const agents = due.length ? await db.list('agent') : [];
  for (const c0 of due.slice(0, max)) {
    if (Date.now() - t0 > budgetMs) break;
    // Réservation : la conversation reste « en attente » tant que la réponse n'est pas partie (un passage interrompu sera repris).
    const claimed = { ...c0, relayLock: iso(d), relayTries: (c0.relayTries || 0) + 1 };
    if (!(await db.swap('wa_conv', c0.id, 'relayLock', c0.relayLock ?? null, claimed))) { out.results.push({ id: c0.id, action: 'pris ailleurs' }); continue; }
    const release = async (patch) => { const f = await db.get('wa_conv', c0.id); if (f) { Object.assign(f, { relayLock: null }, typeof patch === 'function' ? patch(f) : patch); await db.put('wa_conv', f.id, f); } };
    let r;
    try {
      const last = [...(claimed.history || [])].reverse().find((h) => h.r === 'user');
      const text = last && !/^\[[a-z_]+\]$/.test(last.t || '') ? last.t : '';
      if (claimed.relayTries > 3) { await release({ waitSince: null, relayTries: 0, needsHuman: true }); r = { action: 'abandon' }; } // trois échecs : l'équipe est prévenue
      else if (claimed.human || (digits(cat.CFG.ownerWa) && digits(cat.CFG.ownerWa) === claimed.id) || !text) { await release({ waitSince: null, relayTries: 0 }); r = { action: 'skipped' }; }
      else {
        const agent = agents.find((a) => a.phone && digits(a.phone) === claimed.id) || null;
        const m = { from: claimed.id, name: claimed.name, text, type: 'text', ts: Date.parse(claimed.lastInAt) || d.now() };
        // Le client a réécrit pendant la réflexion : on recommence au prochain passage. L'équipe a répondu (l'attente est levée) : l'agent s'efface.
        const stop = (f) => ((f.seq || 0) > (claimed.seq || 0) ? 'superseded' : f.human || !f.waitSince ? 'human_took_over' : null);
        r = await aiAnswer(claimed, m, { cat, agent, d, rx: Date.now(), stop, relay: true, note: only ? ASK_NOTE : RELAY_NOTE(min) });
        if (r.action === 'superseded') await release((f) => ({ relayTries: Math.max(0, (f.relayTries || 1) - 1) }));
        else if (r.action === 'human_took_over') await release({ relayTries: 0 });
      }
    } catch (e) { // panne de l'IA ou de l'envoi : nouvel essai au passage suivant
      await release({}).catch(() => {});
      r = { action: 'error', error: String(e.message || e).slice(0, 200) };
    }
    if (r.replied) out.done += 1;
    out.results.push({ id: c0.id, action: r.action, ...(r.error ? { error: r.error } : {}) });
  }
  await tick;
  return out;
}

// État du relais pour Réglages : délai, dernière exécution de la minuterie, conversations en attente.
export async function relayStatus(d) {
  const cat = await loadCat(d.db);
  let tick = null;
  try { tick = JSON.parse((await d.db.getSecret('wa_tick')) || 'null'); } catch { /* rien */ }
  const cronAt = await d.db.getSecret('wa_tick_cron');
  const waiting = (await d.db.list('wa_conv', { 'data->>waitSince': 'gte.2000' })).filter((c) => c.waitSince).length;
  return { active: aiActive(cat.CFG), relayMin: relayMinutes(cat.CFG), pauseH: pauseHours(cat.CFG), lastAt: tick?.at || null, lastBy: tick?.by || null, cronAt: cronAt || null, waiting };
}

const publicDraft = (b) => ({ client: b.client, phone: b.phone, date: b.date, time: b.time, dur: b.dur, items: b.items, safari: b.safari, options: b.options, demands: b.demands, paid: b.pays, missing: b.missing });

const blankDraft = () => ({ items: {}, unit: {}, safari: {}, sunit: {}, options: [], oprice: {}, gear: {}, demands: [], pays: [], dur: 60, member: false });

// Applique les détails lus par l'IA sur un booking. Pur (aucun accès à la base) : sert aussi au contrôle des prix et au simulateur.
export function applyBooking(b, x, cat) {
  if (x.client_name) b.client = x.client_name;
  if (x.date) b.date = x.date;
  if (x.time) b.time = x.time;
  const dur = x.duration_min || (x.duration_hours === 2 ? 120 : x.duration_hours === 1 ? 60 : x.duration_hours === 0.5 ? 30 : 0);
  const durChanged = dur && dur !== b.dur;
  if (dur) b.dur = dur;
  if (Array.isArray(x.items) && x.items.length) {
    b.items = {}; b.unit = {};
    for (const it of x.items) {
      if (!cat.ACT[it.code] || !(it.qty > 0)) continue;
      b.items[it.code] = (b.items[it.code] || 0) + it.qty;
      b.unit[it.code] = it.unit_price > 0 ? it.unit_price : priceOf(cat, it.code, b.dur) ?? 0;
    }
  } else if (durChanged) { // la durée change sans que les véhicules soient répétés : prix catalogue de la nouvelle durée
    for (const k of Object.keys(b.items || {})) b.unit[k] = priceOf(cat, k, b.dur) ?? b.unit[k] ?? 0;
  }
  if (x.safari && Object.values(x.safari).some((q) => q > 0)) b.safari = Object.fromEntries(Object.entries(x.safari).filter(([k, q]) => cat.SAFARI[k] && q > 0));
  if (Array.isArray(x.options)) b.options = [...new Set(x.options.filter((k) => cat.OPTIONS[k]))];
  if (Array.isArray(x.demands) && x.demands.length) b.demands = x.demands.map((t) => ({ tag: t, detail: '' }));
  if (x.notes) b.notes = x.notes;
  // Promotion du matin et de la nuit : l'appli la calcule selon l'heure de départ. Un prix spécial (agent, équipe) n'est pas touché.
  const pp = +cat.CFG?.promoPct || 0;
  if (pp > 0) for (const k of Object.keys(b.items || {})) {
    const full = priceOf(cat, k, b.dur);
    if (full == null) continue;
    const u = b.unit?.[k];
    if (u == null || u === full || u === Math.round(full * (100 - pp)) / 100) (b.unit = b.unit || {})[k] = rateOf(cat, k, b.dur, b.time);
  }
  return b;
}

async function buildDraft(x, prev, { conv, agent, m, cat, d, missing }) {
  const b = prev ? structuredClone(prev) : {
    id: uid(), num: '', status: 'draft', source: 'whatsapp', createdAt: iso(d),
    items: {}, unit: {}, safari: {}, sunit: {}, options: [], oprice: {}, gear: {}, demands: [], pays: [], vehicles: [], ext: {},
    guide: '', contract: false, briefing: false, arrivedAt: null, alerted: {}, after: null, notes: '', history: [], dur: 60, member: false,
    agentId: agent ? agent.id : '', pct: agent ? +agent.pct || 0 : 0, channel: agent ? 'Agent / plateforme' : 'WhatsApp',
    waFrom: '+' + digits(m.from), waRole: conv.role, waText: '', client: '', phone: '', date: '', time: '',
  };
  applyBooking(b, x, cat);
  if (conv.role === 'client') b.phone = '+' + digits(m.from);
  else if (x.client_phone) b.phone = x.client_phone;
  if (agent && x.paid_to_agent > 0) b.pays = [{ mode: 'agent', amount: +x.paid_to_agent, at: dubaiTime(d.now()) }];
  for (const k of Object.keys(b.items)) if (cat.ACT[k]?.gear) b.gear[k] = (b.gear[k] || []).slice(0, b.items[k]);
  const c = await findClient(d.db, b.phone);
  if (c) { b.member = !!c.member; if (!b.client) b.client = c.name; } // nom du registre en priorité
  if (!b.client && conv.role === 'client') b.client = m.name || ''; // sinon le nom WhatsApp
  if (!b.num && b.date) b.num = await nextNum(d.db, b.date);
  b.missing = missing;
  b.waText = [b.waText, m.text].filter(Boolean).join('\n').slice(-1500);
  b.history.push({ t: dubaiTime(d.now()), x: (prev ? 'Mis à jour' : 'Reçu') + ' par WhatsApp · ' + (agent ? 'agent ' + agent.name : 'client direct') + (missing.length ? ' · manque : ' + missing.join(', ') : '') });
  return b;
}

async function nextNum(db, date) {
  const n = (await db.list('booking', { 'data->>date': 'eq.' + date })).length + 1;
  return 'WA-' + date.slice(2).replace(/-/g, '') + '-' + String(n).padStart(2, '0');
}

/* ---------- Réponse au message de suivi (20 h) ---------- */
async function handleFeedback(m, conv, cat, d) {
  const b = await d.db.get('booking', conv.feedbackBookingId);
  const res = await d.claude.classifyFeedback({ text: m.text, lang: conv.lang });
  conv.lang = res.language || conv.lang;
  conv.stage = 'idle'; conv.feedbackBookingId = null;
  if (!b) { if (res.reply) await reply(d, conv, res.reply); return { action: 'feedback_orphan' }; }
  b.feedback = { ...(b.feedback || {}), answer: m.text, sentiment: res.sentiment, answeredAt: iso(d) };
  const after = b.after || { accident: 'non', note: '' };
  let text = res.reply || '';
  if (res.sentiment === 'positive') {
    after.mood = 'content';
    if (cat.CFG.reviewUrl) {
      text = (text ? text + '\n\n' : '') + tx(conv.lang).review(cat.CFG.reviewUrl);
      after.review = 'lien'; b.feedback.reviewSentAt = iso(d);
    } else after.review = after.review || 'pas';
    b.history.push({ t: dubaiTime(d.now()), x: 'Client satisfait (WhatsApp)' + (cat.CFG.reviewUrl ? ' · lien avis Google envoyé' : '') });
  } else {
    after.mood = res.sentiment === 'neutral' ? 'moyen' : 'mecontent';
    after.review = 'pas';
    b.feedback.needsFollowUp = true;
    conv.needsHuman = true;
    b.history.push({ t: dubaiTime(d.now()), x: 'Client ' + (res.sentiment === 'neutral' ? 'mitigé' : 'mécontent') + ' (WhatsApp) : « ' + m.text.slice(0, 200) + ' » · pas de lien avis' });
    await ping(d, { title: res.sentiment === 'neutral' ? 'Client mitigé' : '⚠️ Client mécontent', body: `${b.client} · « ${m.text.slice(0, 120)} »`, url: '/#actions', tag: 'fb-' + b.id });
    if (cat.CFG.ownerWa) {
      try { await d.wa.sendText(cat.CFG.ownerWa, `⚠️ Client ${res.sentiment === 'neutral' ? 'mitigé' : 'mécontent'} : ${b.client} (${b.phone})\n${b.num} · ${svcLabel(cat, b)}\n« ${m.text.slice(0, 300)} »`); } catch (e) { /* le responsable n'a pas écrit depuis 24 h : l'alerte reste visible dans l'appli */ }
    }
  }
  b.after = after;
  await d.db.put('booking', b.id, b);
  if (text) await reply(d, conv, text);
  return { action: 'feedback_' + res.sentiment, bookingId: b.id };
}

/* ---------- Simulateur de l'appli : même réflexion que sur le vrai numéro, rien n'est envoyé ni enregistré ---------- */
export async function simulate({ history = [], text = '', draft = null, as = 'client', name = '' } = {}, d, opt = {}) {
  const t0 = Date.now();
  const cat = await loadCat(d.db);
  const tDb = Date.now() - t0;
  const clean = (t) => String(t || '').slice(0, 2000);
  const hist = [...(Array.isArray(history) ? history : []).filter((h) => h && h.t).map((h) => ({ r: h.r === 'user' ? 'user' : 'assistant', t: clean(h.t), ...(h.by === 'team' ? { by: 'team' } : {}) })), { r: 'user', t: clean(text) }].slice(-HISTORY);
  const agent = as === 'agent' ? { name: 'Agent test', pct: 20 } : null;
  const now = d.now();
  const prev = draft && typeof draft === 'object' ? { ...blankDraft(), ...draft } : null;
  const res = await think({
    role: agent ? 'agent' : 'client', agent, name: String(name || '').slice(0, 60), cat, draft: prev && publicDraft(prev), draftFull: prev, history: hist, text: clean(text),
    today: dubaiDate(now), time: dubaiTime(now), weekday: new Date(now + 4 * 3600e3).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }),
  }, d, opt);
  let next = prev;
  if ((res.intent === 'new_booking' || res.intent === 'update_booking') && res.booking) {
    next = applyBooking(structuredClone(prev || { ...blankDraft(), client: '', date: '', time: '' }), res.booking, cat);
    next.missing = res.missing || [];
  }
  const c = next ? calc(cat, next) : null;
  return {
    reply: res.reply, blocked: res.blocked || '', language: res.language, intent: res.intent, needs_human: !!res.needs_human, missing: res.missing || [], guard: res.guard,
    draft: next,
    summary: next ? { label: svcLabel(cat, next), dur: next.dur, date: next.date || '', time: next.time || '', client: next.client || '', total: c.total, options: (next.options || []).map((k) => cat.OPTIONS[k]?.[0] || k) } : null,
    ms: { total: Date.now() - t0, ai: res.meta?.ms ?? null, db: tDb }, model: res.meta?.model || '', tokens: { in: res.meta?.tokensIn ?? null, out: res.meta?.tokensOut ?? null },
    region: process.env.VERCEL_REGION || '', live: aiActive(cat.CFG),
  };
}

// L'agent IA n'a pas pu répondre (panne de l'API, clé, quota…) : la conversation passe en « À traiter » et l'erreur est gardée pour le diagnostic.
export async function markAiError(m, e, d) {
  const msg = String(e?.message || e).slice(0, 300);
  await d.db.putSecret('wa_last_error', JSON.stringify({ at: iso(d), de: digits(m.from), erreur: msg })).catch(() => {});
  const conv = await d.db.get('wa_conv', digits(m.from));
  if (!conv) return;
  conv.needsHuman = true;
  await d.db.put('wa_conv', conv.id, conv);
}

/* ---------- Validation par la réception : agenda + confirmation ---------- */
export async function confirmBooking(id, { notify = true, by = '' } = {}, d) {
  const db = d.db;
  const b = await db.get('booking', id);
  if (!b) throw Object.assign(new Error('Booking introuvable'), { status: 404 });
  const cat = await loadCat(db);
  const agents = await agentsMap(db);
  const out = { calendar: 'off', whatsapp: notify ? 'skipped' : 'off' };
  if (d.cal) {
    try { b.calEventId = await d.cal.upsert(cat, b, agents); out.calendar = 'ok'; } catch (e) { out.calendar = 'error'; out.calendarError = e.message; }
  }
  if (notify && d.wa) {
    const c = calc(cat, b);
    const ag = b.agentId ? agents[b.agentId] : null;
    // Agent : récap avec commission. Client direct : simple confirmation, aucune commission.
    const to = ag ? ag.phone : b.phone;
    if (!to) out.whatsapp = 'no_phone';
    else {
      const conv = (await db.get('wa_conv', digits(to))) || newConv(to);
      const lang = conv.lang || b.lang || 'en';
      const text = ag ? agentMsg(cat, b, ag) : tx(lang).confirm({ name: firstName(b.client), date: fmtLong(b.date, lang), time: b.time, activity: svcLabel(cat, b), options: (b.options || []).map((k) => cat.OPTIONS[k]?.[0]).join(', '), rest: c.rest, restTxt: aed(c.rest) });
      const template = ag
        ? { name: TEMPLATE_NAMES.agent, lang: 'fr', params: [ag.name, b.num, b.client, fmtLong(b.date), b.time, svcLabel(cat, b), aed(c.agentPart), c.agentOwes > 0.01 ? bt('À reverser à Wild : ') + aed(c.agentOwes) : c.agentOwes < -0.01 ? 'Wild vous doit : ' + aed(-c.agentOwes) : 'Réglé'] }
        : { name: TEMPLATE_NAMES.confirm, lang, params: [firstName(b.client) || 'there', fmtLong(b.date, lang), b.time, svcLabel(cat, b), c.rest > 0 ? aed(c.rest) : '0 AED'] };
      try {
        const r = await d.wa.send(to, text, { lastInAt: conv.lastInAt, template });
        await logMsg(db, d, { phone: to, dir: 'out', text, by: by || 'staff', waId: r.id || undefined, via: r.via });
        conv.lastAt = iso(d); conv.lastText = text; pushHist(conv, 'assistant', text);
        if (conv.draftId === id) { conv.draftId = null; conv.stage = 'idle'; }
        await db.put('wa_conv', conv.id, conv);
        out.whatsapp = r.via === 'template' ? 'template' : r.outsideWindow ? 'sent_outside_window' : 'ok';
        out.to = ag ? ag.name : b.client;
      } catch (e) { out.whatsapp = 'error'; out.whatsappError = e.message; }
    }
  }
  b.history = b.history || [];
  b.history.push({ t: dubaiTime(d.now()), x: 'Confirmé' + (by ? ' par ' + by : '') + ' · agenda : ' + label(out.calendar) + ' · WhatsApp : ' + label(out.whatsapp) });
  await db.put('booking', b.id, b);
  return out;
}
const label = (s) => ({ ok: 'ok', off: 'non configuré', skipped: 'non envoyé', no_phone: 'pas de numéro', error: 'erreur', template: 'ok (modèle)', sent_outside_window: 'envoyé (hors fenêtre 24 h)' }[s] || s);

/* ---------- Modification / annulation : mise à jour de l'agenda ---------- */
export async function syncBooking(id, { deleted = false, calEventId = null } = {}, d) {
  if (!d.cal) return { calendar: 'off' };
  if (deleted) { await d.cal.remove(calEventId); return { calendar: 'removed' }; }
  const b = await d.db.get('booking', id);
  if (!b) return { calendar: 'missing' };
  if (['cancelled', 'noshow', 'draft'].includes(b.status)) {
    if (b.calEventId) { await d.cal.remove(b.calEventId); delete b.calEventId; await d.db.put('booking', b.id, b); return { calendar: 'removed' }; }
    return { calendar: 'none' };
  }
  const cat = await loadCat(d.db);
  const evId = await d.cal.upsert(cat, b, await agentsMap(d.db));
  if (evId !== b.calEventId) { b.calEventId = evId; await d.db.put('booking', b.id, b); }
  return { calendar: 'ok' };
}

/* ---------- 20 h : demander au client s'il est content ---------- */
export async function runFeedback(d, { date } = {}) {
  const db = d.db;
  const day = date || dubaiDate(d.now());
  const cat = await loadCat(db);
  const bookings = await db.list('booking', { 'data->>date': 'eq.' + day, 'data->>status': 'eq.done' });
  const sent = [], skipped = [];
  const seen = new Set();
  for (const b of bookings) {
    const why = b.feedback?.askedAt ? 'déjà demandé' : !b.phone ? 'pas de numéro' : b.agentId && !cat.CFG.feedbackAgents ? 'client agent' : seen.has(digits(b.phone)) ? 'même client' : '';
    if (why) { skipped.push({ id: b.id, why }); continue; }
    seen.add(digits(b.phone));
    const conv = (await db.get('wa_conv', digits(b.phone))) || newConv(b.phone);
    if (!conv.name) conv.name = b.client;
    const lang = conv.lang || 'en';
    const text = tx(lang).feedback({ name: firstName(b.client) });
    try {
      const r = await d.wa.send(b.phone, text, { lastInAt: conv.lastInAt, template: { name: TEMPLATE_NAMES.feedback, lang, params: [firstName(b.client) || 'there'] } });
      await logMsg(db, d, { phone: b.phone, dir: 'out', text, by: 'ai', waId: r.id || undefined, via: r.via });
      b.feedback = { askedAt: iso(d), via: r.via };
      b.history = [...(b.history || []), { t: dubaiTime(d.now()), x: 'Message de suivi envoyé (satisfaction)' }];
      await db.put('booking', b.id, b);
      conv.stage = 'await_feedback'; conv.feedbackBookingId = b.id; conv.lastAt = iso(d); conv.lastText = text; pushHist(conv, 'assistant', text);
      await db.put('wa_conv', conv.id, conv);
      sent.push(b.id);
    } catch (e) { skipped.push({ id: b.id, why: 'erreur : ' + e.message }); }
  }
  return { date: day, sent: sent.length, skipped };
}

/* ---------- Réponse manuelle depuis l'appli ---------- */
export async function sendManual(phone, text, by, d) {
  const conv = (await d.db.get('wa_conv', digits(phone))) || newConv(phone);
  const id = await d.wa.sendText(conv.phone, text);
  await logMsg(d.db, d, { phone, dir: 'out', text, by: 'staff:' + (by || ''), waId: id || undefined });
  const cfg = (await loadCat(d.db)).CFG;
  conv.humanUntil = new Date(d.now() + pauseHours(cfg) * 3600e3).toISOString(); // l'équipe a la main, comme après une réponse depuis le téléphone
  conv.waitSince = null; conv.relayLock = null; conv.relayTries = 0;
  conv.needsHuman = false; conv.unread = 0; conv.lastAt = iso(d); conv.lastText = text; pushHist(conv, 'assistant', text, 'team');
  await d.db.put('wa_conv', conv.id, conv);
  return { ok: true };
}

/* ---------- Coexistence : l'équipe répond depuis le téléphone ---------- */
export async function markHumanFromEcho(e, d) {
  const conv = await d.db.get('wa_conv', digits(e.to));
  if (!conv) return;
  const cfg = (await loadCat(d.db)).CFG;
  conv.humanUntil = new Date(d.now() + pauseHours(cfg) * 3600e3).toISOString(); // l'équipe a la main (6 h par défaut)
  conv.waitSince = null; conv.relayLock = null; conv.relayTries = 0; // le client a sa réponse : le compte à rebours du relais s'arrête
  if (e.text) { pushHist(conv, 'assistant', e.text, 'team'); await logMsg(d.db, d, { phone: e.to, dir: 'out', text: e.text, by: 'phone' }); }
  conv.lastAt = iso(d);
  await d.db.put('wa_conv', conv.id, conv);
}

export async function updateStatus(s, d) {
  const msg = await d.db.get('wa_msg', s.id);
  if (!msg) return;
  msg.status = s.status;
  if (s.error) msg.error = (s.error.code || '') + ' ' + (s.error.title || s.error.message || '');
  await d.db.put('wa_msg', s.id, msg);
}
