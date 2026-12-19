// Import des bookings saisis directement dans Google Agenda (par l'équipe ou par un agent qui invite l'agenda).
// Chaque nouvel événement devient un booking confirmé dans l'appli ; un événement déplacé dans l'agenda
// déplace le booking correspondant (tant que la sortie n'a pas commencé).
import crypto from 'node:crypto';
import { loadCat, ping } from './agent.js';
import { readByRules } from './mail.js';
import { priceOf, digits, dubaiDate, dubaiTime, r2, svcLabel, fmtLong } from './catalog.js';

const DUBAI = 'Asia/Dubai';
// Date et heure à Dubaï d'un instant ISO
export function dubaiParts(iso) {
  const d = new Date(iso);
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: DUBAI, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
// Heure « affichée » de l'événement dans son propre fuseau : l'équipe saisit l'heure de l'activité à Dubaï,
// même si son agenda est réglé sur un autre fuseau (ex. Tunis). Les événements créés par l'appli sont en Asia/Dubai.
export function wallParts(start) {
  const tz = start.timeZone || DUBAI;
  try {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const p = Object.fromEntries(f.formatToParts(new Date(start.dateTime)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch { return dubaiParts(start.dateTime); }
}

// Lecture par règles : modèle du catalogue, quantité, durée (quand l'agent IA n'est pas disponible)
const nrm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function guessItems(cat, text) {
  const t = nrm(text);
  const seats = +((/(\d)\s*(?:seats?|seater|places?|pers(?:onnes?)?\b|p\b)/.exec(t) || /\br\s?(\d)\b/.exec(t) || [])[1] || 0);
  const cands = Object.entries(cat.ACT).filter(([, M]) => !M.off).map(([k, M]) => [k, M, nrm(M.short || M.name).replace(/\s*\d+\s*p$/, '').trim()]).filter(([, , fam]) => fam && t.includes(fam));
  if (!cands.length) return null;
  const pick = cands.find(([, M]) => seats && M.seats === seats) || cands.sort((a, b) => b[2].length - a[2].length)[0];
  const qty = +((/(\d+)\s*(?:vehicles?|vehicule?s?|machines?|buggys?|buggies|quads?|bikes?|motos?|x\b|\(s\))/.exec(t) || /^\s*(\d+)\s+[a-z]/.exec(t) || [])[1] || 1);
  const h = /(\d(?:[.,]5)?)\s*(?:h|hours?|heures?)\b/.exec(t), mi = /\b(30)\s*(?:min|minutes?)\b/.exec(t);
  const dur = h ? Math.round(parseFloat(h[1].replace(',', '.')) * 60) : mi ? 30 : 0;
  return { code: pick[0], qty: Math.min(Math.max(qty, 1), 20), dur };
}
const gcalBookingId = (eventId) => 'gc-' + crypto.createHash('sha1').update(String(eventId)).digest('hex').slice(0, 16);

async function readState(db) { try { return JSON.parse((await db.getSecret('cal_import')) || '{}'); } catch { return {}; } }

export function agentForEvent(ev, agents) {
  const mails = [ev.organizer?.email, ev.creator?.email, ...(ev.attendees || []).map((a) => a.email)].filter(Boolean).map((x) => x.toLowerCase());
  return Object.values(agents || {}).find((a) => a && !a.archived && a.email && mails.includes(String(a.email).trim().toLowerCase())) || null;
}

async function nextNum(db, date) {
  const n = (await db.list('booking', { 'data->>date': 'eq.' + date })).length + 1;
  return 'GC-' + date.slice(2).replace(/-/g, '') + '-' + String(n).padStart(2, '0');
}

export async function bookingFromEvent(ev, d, { cat, agents, useAi }) {
  const { date, time } = wallParts(ev.start);
  const mins = Math.round((new Date(ev.end?.dateTime || ev.start.dateTime) - new Date(ev.start.dateTime)) / 60000);
  const text = [ev.description || '', ev.location ? 'Lieu : ' + ev.location : ''].filter(Boolean).join('\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ');
  const m = { from: ev.organizer?.email || 'Google Agenda', fromAddr: (ev.organizer?.email || '').toLowerCase(), fromName: ev.organizer?.displayName || '', subject: ev.summary || '', text, replyTo: '', date: ev.start.dateTime };
  let x = {};
  let aiErr = '';
  if (useAi && d.claude) { try { x = await d.claude.readEmail({ cat, mail: m, today: dubaiDate(d.now()) }); } catch (e) { x = {}; aiErr = e.message; } }
  if (!x.client_name && !x.items) { const r = readByRules(m); x = { ...r, ...x, client_name: x.client_name || '' }; }
  const full = (ev.summary || '') + '\n' + text;
  if (!x.client_phone) x.client_phone = ((/(\+\d[\d \t().-]{7,16}\d)/.exec(full) || /\b(05\d[\d \t-]{6,9}\d)\b/.exec(full) || [])[1] || '');
  if (!(x.items || []).length && !Object.keys(x.safari || {}).length) { const g = guessItems(cat, full); if (g) { x.items = [{ code: g.code, qty: g.qty }]; if (g.dur && !x.duration_hours) x.duration_hours = g.dur / 60; } }
  if (!(x.total_price > 0)) { const pm = /total[^\d\n]{0,12}([\d,]+(?:\.\d+)?)/i.exec(full); if (pm) { x.total_price = +pm[1].replace(/,/g, ''); x.currency = x.currency || 'AED'; } }
  const agent = agentForEvent(ev, agents);
  const dur = x.duration_hours === 2 ? 120 : x.duration_hours === 0.5 ? 30 : x.duration_hours === 1 ? 60 : mins >= 25 && mins <= 240 ? (mins <= 45 ? 30 : mins <= 90 ? 60 : 120) : 60;
  const b = {
    id: gcalBookingId(ev.id), num: await nextNum(d.db, date), status: 'up', source: 'gcal', gcalId: ev.id, calEventId: ev.id,
    channel: agent ? 'Agent' : 'Google Agenda', createdAt: new Date(d.now()).toISOString(),
    client: (x.client_name || ((seg) => (/\d|seat|tour|buggy|quad|safari|maverick|ride|sortie/i.test(seg) ? '' : seg))((ev.summary || '').split(/[·|\-–—,:]/)[0].trim()) || 'Client à préciser').trim().slice(0, 80),
    phone: x.client_phone ? '+' + digits(x.client_phone) : '', email: x.client_email || '',
    date, time, dur, items: {}, unit: {}, safari: {}, sunit: {}, options: [], oprice: {}, gear: {}, demands: [], pays: [], vehicles: [], ext: {},
    guide: '', contract: false, briefing: false, arrivedAt: null, alerted: {}, after: null, history: [], member: false,
    agentId: agent ? agent.id : '', pct: agent ? +agent.pct || 0 : 0, lang: x.language || '',
    notes: [ev.summary ? 'Agenda : ' + ev.summary : '', text ? text.slice(0, 600) : ''].filter(Boolean).join(' · '),
  };
  if (b.phone.length < 8) b.phone = '';
  for (const it of x.items || []) {
    if (!cat.ACT[it.code] || !(it.qty > 0)) continue;
    b.items[it.code] = (b.items[it.code] || 0) + it.qty;
    b.unit[it.code] = priceOf(cat, it.code, dur) ?? 0;
    if (cat.ACT[it.code].gear) b.gear[it.code] = [];
  }
  for (const [k, q] of Object.entries(x.safari || {})) if (cat.SAFARI[k] && q > 0) { b.safari[k] = q; b.sunit[k] = cat.SAFARI[k][1]; }
  const lines = [...Object.keys(b.items).map((k) => ['i', k]), ...Object.keys(b.safari).map((k) => ['s', k])];
  const aed = !x.currency || /^aed$/i.test(x.currency);
  if (aed && x.total_price > 0 && lines.length === 1) { const [t, k] = lines[0]; if (t === 'i') b.unit[k] = r2(x.total_price / b.items[k]); else b.sunit[k] = r2(x.total_price / b.safari[k]); }
  b.history.push({ t: dubaiTime(d.now()), x: 'Créé depuis Google Agenda' + (agent ? ' · agent ' + agent.name : '') + ' · « ' + String(ev.summary || '').slice(0, 80) + ' »' + (lines.length ? '' : ' · activité à préciser') + (aiErr ? ' · lecture IA indisponible (' + aiErr.slice(0, 80) + ')' : '') });
  return b;
}

export async function runCalImport(d, { budgetMs = 22000 } = {}) {
  if (!d.cal || !d.cal.list) return { skipped: 'Google Agenda non configuré' };
  const t0 = Date.now(), db = d.db, now = d.now();
  const st = await readState(db);
  const params = { singleEvents: 'true', orderBy: 'startTime', maxResults: '250', showDeleted: 'false',
    timeMin: new Date(now - 864e5).toISOString(), timeMax: new Date(now + 120 * 864e5).toISOString() };
  const full = st.v !== 2; // nouvelle version de l'import : on relit tout une fois
  if (st.lastRun && !full) params.updatedMin = new Date(Date.parse(st.lastRun) - 10 * 60000).toISOString();
  const res = await d.cal.list(params);
  const events = (res.items || []).filter((e) => e.status !== 'cancelled');
  const out = { seen: events.length, created: 0, moved: 0, ignored: 0, pending: 0 };
  st.log = st.log || [];
  if (events.length) {
    const since = dubaiDate(now - 3 * 864e5);
    const bookings = await db.list('booking', { 'data->>date': 'gte.' + since });
    const byEv = new Map();
    for (const b of bookings) { if (b.calEventId) byEv.set(b.calEventId, b); if (b.gcalId) byEv.set(b.gcalId, b); }
    let cat = null, agents = null, ai = 0;
    for (const ev of events) {
      if (Date.now() - t0 > budgetMs) { out.pending++; continue; }
      if (/gserviceaccount\.com$/i.test(ev.creator?.email || '')) continue; // créé par l'appli elle-même
      if (!ev.start?.dateTime) { out.ignored++; continue; } // journée entière : pas d'heure de départ
      const known = byEv.get(ev.id) || (await db.get('booking', gcalBookingId(ev.id)));
      const { date, time } = wallParts(ev.start);
      if (known) {
        if (known.source === 'gcal' && known.status === 'up' && !Object.keys(known.items || {}).length && !Object.keys(known.safari || {}).length && ai < 6) {
          cat = cat || (await loadCat(db)); agents = agents || Object.fromEntries((await db.list('agent')).map((a) => [a.id, a]));
          if (d.claude) ai++;
          const nb = await bookingFromEvent(ev, d, { cat, agents, useAi: true });
          if (Object.keys(nb.items).length || Object.keys(nb.safari).length) {
            Object.assign(known, { items: nb.items, unit: nb.unit, safari: nb.safari, sunit: nb.sunit, gear: nb.gear, dur: nb.dur });
            if ((!known.client || known.client === (ev.summary || '').split(/[·|\-–—,:]/)[0].trim()) && nb.client) known.client = nb.client;
            if (!known.phone || known.phone.length < 10) known.phone = nb.phone;
            (known.history = known.history || []).push({ t: dubaiTime(now), x: 'Activité lue dans l\'agenda : ' + svcLabel(cat, known) });
            await db.put('booking', known.id, known); out.moved++;
            st.log.unshift({ at: new Date(now).toISOString(), title: String(ev.summary || '').slice(0, 100), result: 'activité complétée', bookingId: known.id });
          }
        }
        if (known.status === 'up' && !known.arrivedAt && (known.date !== date || known.time !== time)) {
          const was = known.date + ' ' + known.time;
          known.date = date; known.time = time;
          (known.history = known.history || []).push({ t: dubaiTime(now), x: 'Déplacé dans Google Agenda : ' + was + ' → ' + date + ' ' + time });
          await db.put('booking', known.id, known); out.moved++;
          st.log.unshift({ at: new Date(now).toISOString(), title: String(ev.summary || '').slice(0, 100), result: 'déplacé', bookingId: known.id });
        }
        continue;
      }
      if (new Date(ev.end?.dateTime || ev.start.dateTime).getTime() < now - 6 * 3600e3) { out.ignored++; continue; } // déjà passé
      cat = cat || (await loadCat(db));
      agents = agents || Object.fromEntries((await db.list('agent')).map((a) => [a.id, a]));
      const useAi = ai < 6; if (useAi && d.claude) ai++;
      const b = await bookingFromEvent(ev, d, { cat, agents, useAi });
      await db.put('booking', b.id, b); out.created++;
      byEv.set(ev.id, b);
      st.log.unshift({ at: new Date(now).toISOString(), title: String(ev.summary || '').slice(0, 100), result: 'booking créé', bookingId: b.id });
      await ping(d, { title: 'Booking ajouté depuis Google Agenda', body: `${b.client} · ${fmtLong(b.date)} ${b.time}${Object.keys(b.items).length || Object.keys(b.safari).length ? ' · ' + svcLabel(cat, b) : ' · activité à préciser'}`, url: '/#booking', tag: 'gcal-' + b.id });
    }
  }
  if (!out.pending) st.lastRun = new Date(now).toISOString();
  if (!out.pending) st.v = 2;
  st.log = st.log.slice(0, 30); st.lastError = '';
  await db.putSecret('cal_import', JSON.stringify(st));
  return out;
}

export async function calImportStatus(db) {
  const st = await readState(db);
  return { lastRun: st.lastRun || null, lastError: st.lastError || '', log: (st.log || []).slice(0, 12) };
}
