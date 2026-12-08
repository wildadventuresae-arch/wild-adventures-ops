// Boîte de réservation par e-mail (ex. info@thekingofdesert.com) : chaque e-mail de booking
// (site web, GetYourGuide, Viator…) devient un booking « à valider » dans l'appli. Rien n'est envoyé au client.
import crypto from 'node:crypto';
import { connectImap, imapDate } from './imap.js';
import { parseMail } from './mime.js';
import { loadCat, ping } from './agent.js';
import { priceOf, digits, dubaiDate, dubaiTime, r2, svcLabel, fmtLong } from './catalog.js';

export function mailConfig(env = process.env) {
  const user = (env.MAIL_IMAP_USER || '').trim();
  const pass = env.MAIL_IMAP_PASSWORD || '';
  if (!user || !pass) return null;
  return {
    host: (env.MAIL_IMAP_HOST || 'imap.hostinger.com').trim(), port: +env.MAIL_IMAP_PORT || 993, user, pass,
    secure: env.MAIL_IMAP_SECURE !== 'false', lookbackDays: +env.MAIL_LOOKBACK_DAYS || 3,
  };
}

const PLATFORMS = [
  ['getyourguide', 'GetYourGuide'], ['viator', 'Viator'], ['tripadvisor', 'Tripadvisor'], ['klook', 'Klook'],
  ['headout', 'Headout'], ['musement', 'Musement'], ['civitatis', 'Civitatis'], ['tiqets', 'Tiqets'],
  ['bokun', 'Bókun'], ['rezdy', 'Rezdy'], ['fareharbor', 'FareHarbor'], ['airbnb', 'Airbnb'], ['booking.com', 'Booking.com'],
];
const KEYWORDS = /\b(book(ing|ed)?|r[ée]serv\w*|reservation|order|commande|confirm\w*|cancel\w*|annul\w*|payment|paiement|new sale|nouvelle vente|amend\w*|changed?)\b/i;
const NOT_BOOKING = /\b(newsletter|unsubscribe from (our|this) (list|newsletter)|payout|invoice from|webinar|review (request|reminder)|leave a review|password reset|verify your|security alert|statement)\b/i;

export function platformOf(m) {
  const hay = (m.fromAddr + ' ' + m.fromName + ' ' + m.subject).toLowerCase();
  for (const [k, label] of PLATFORMS) if (hay.includes(k)) return { key: k.replace(/\W/g, ''), label };
  return null;
}

// Tri grossier avant lecture : seuls les e-mails qui ressemblent à une réservation sont lus en détail.
export function looksLikeBooking(m, ownDomain = '') {
  if (NOT_BOOKING.test(m.subject)) return false;
  if (platformOf(m)) return KEYWORDS.test(m.subject) || /booking|reservation|r[ée]servation/i.test(m.text.slice(0, 3000));
  const fromOwn = ownDomain && m.fromAddr.endsWith('@' + ownDomain);
  const viaSite = /wordpress|woocommerce|stripe|wix|shopify|no-?reply|noreply|notification/i.test(m.fromAddr) || fromOwn;
  return KEYWORDS.test(m.subject) && (viaSite || /\b(booking|reservation|r[ée]servation|order|commande)\b/i.test(m.subject));
}

/* ---------- Lecture sans IA (règles) ---------- */
const MONTHS = { jan: 1, feb: 2, fév: 2, fev: 2, mar: 3, apr: 4, avr: 4, may: 5, mai: 5, jun: 6, juin: 6, jul: 7, juil: 7, aug: 8, aoû: 8, aou: 8, sep: 9, oct: 10, nov: 11, dec: 12, déc: 12 };
const mon = (s) => { s = s.toLowerCase(); for (const k of Object.keys(MONTHS)) if (s.startsWith(k)) return MONTHS[k]; return 0; };
const ymd = (y, m, d) => (y && m && d && m <= 12 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '');

export function findDate(t) {
  let m = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(t); if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /\b(\d{1,2})\s+([A-Za-zÀ-ÿ]{3,9})\.?,?\s+(20\d\d)\b/.exec(t); if (m && mon(m[2])) return ymd(+m[3], mon(m[2]), +m[1]);
  m = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b/.exec(t); if (m && mon(m[1])) return ymd(+m[3], mon(m[1]), +m[2]);
  m = /\b(\d{1,2})[/.](\d{1,2})[/.](20\d\d)\b/.exec(t); if (m) return ymd(+m[3], +m[2], +m[1]);
  return '';
}
export function findTime(t) {
  const m = /\b(\d{1,2})[:h.](\d{2})\s*(am|pm|AM|PM)?\b/.exec(t);
  if (!m) return '';
  let h = +m[1]; const mi = +m[2];
  if (m[3]) { const pm = /pm/i.test(m[3]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  return h < 24 && mi < 60 ? String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0') : '';
}
const field = (t, labels) => {
  for (const l of labels) {
    const m = new RegExp('(?:^|\\n)\\s*' + l + '\\s*[:\\-]?\\s*([^\\n\\t]{2,80})', 'i').exec(t);
    if (m && m[1].trim()) return m[1].trim();
  }
  return '';
};

export function readByRules(m) {
  const t = m.subject + '\n' + m.text;
  const p = platformOf(m);
  const kind = /cancel|annul/i.test(m.subject) ? 'cancellation' : /amend|chang|modif|updated/i.test(m.subject) ? 'modification' : 'new_booking';
  const ref = (/\bGYG[A-Z0-9]{8,14}\b/.exec(t) || /\bBR-\d{6,14}\b/.exec(t) || [])[0]
    || field(t, ['booking reference', 'booking ref(?:erence)?\\.?', 'reference number', 'reference', 'booking (?:id|number|no\\.?)', 'order (?:number|#|no\\.?)', 'commande n[°o]?', 'r[ée]servation n[°o]?']).split(/\s/)[0]
    || ((/#\s?(\d{3,10})\b/.exec(m.subject) || [])[1] || '');
  const name = field(t, ['lead travell?er(?: name)?', 'main (?:customer|traveller|traveler|contact)', 'customer(?: name)?', 'traveller name', 'traveler name', 'guest name', 'full name', 'name', 'nom(?: complet)?', 'client']);
  const phone = (/(\+?\d[\d\s().-]{8,18}\d)/.exec(field(t, ['phone(?: number)?', 'mobile', 't[ée]l[ée]phone', 'whatsapp', 'contact number']) || '') || [])[1] || '';
  const emails = (t.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []).filter((e) => !/getyourguide|viator|tripadvisor|klook|noreply|no-reply|wordpress|stripe/i.test(e) && e.toLowerCase() !== m.fromAddr);
  const guests = +((/\b(\d{1,2})\s*(?:x\s*)?(adults?|participants?|people|persons|pax|travell?ers|guests|personnes|adultes)\b/i.exec(t) || [])[1] || 0);
  const pm = /\b(AED|USD|US\$|EUR|€|\$)\s?([\d,]+(?:\.\d{1,2})?)\b/.exec(t) || /\b([\d,]+(?:\.\d{1,2})?)\s?(AED|USD|EUR|€)\b/.exec(t);
  let total = 0, currency = '';
  if (pm) { const a = /\d/.test(pm[1]) ? pm[1] : pm[2]; const c = /\d/.test(pm[1]) ? pm[2] : pm[1]; total = +a.replace(/,/g, ''); currency = { '€': 'EUR', '$': 'USD', 'US$': 'USD' }[c] || c; }
  const dateZone = field(t, ['date of (?:activity|tour|travel)', 'activity date', 'tour date', 'travel date', 'date', 'date de (?:l.activit[ée]|la sortie)']) || t;
  const product = field(t, ['product', 'tour', 'activity', 'option', 'produit', 'activit[ée]']);
  return {
    kind, source: p ? p.key : 'website', ref: ref.replace(/[^\w-]/g, ''), client_name: name.replace(/\s{2,}/g, ' '),
    client_phone: phone, client_email: emails[0] || '', date: findDate(dateZone) || findDate(t), time: findTime(field(t, ['time', 'start time', 'heure', 'pickup time']) || dateZone),
    guests, total_price: total, currency, product_label: product, paid: !!p || /\b(paid|payé|payment received|paiement reçu)\b/i.test(t),
  };
}

/* ---------- Booking « à valider » ---------- */
export const mailId = (source, ref, messageId) => 'mail-' + crypto.createHash('sha1').update(ref ? source + ':' + ref : 'msg:' + (messageId || Math.random())).digest('hex').slice(0, 16);

export function bookingFromMail(x, m, cat, agents, now) {
  const p = platformOf(m);
  const label = p ? p.label : x.source && x.source !== 'website' && x.source !== 'other' ? x.source[0].toUpperCase() + x.source.slice(1) : 'Site web';
  const agent = p ? Object.values(agents || {}).find((a) => a && !a.archived && a.name && a.name.toLowerCase().includes(p.label.toLowerCase().split(/\W/)[0])) : null;
  const dur = x.duration_hours === 2 ? 120 : x.duration_hours === 0.5 ? 30 : 60;
  const b = {
    id: mailId(x.source || (p && p.key) || 'website', x.ref, m.messageId), num: x.ref || '', mailRef: x.ref || '', status: 'draft', source: 'email',
    channel: label, mailFrom: m.from, mailSubject: m.subject, mailText: (m.text || '').slice(0, 4000),
    createdAt: new Date(now).toISOString(), client: x.client_name || '', phone: x.client_phone ? '+' + digits(x.client_phone) : '', email: x.client_email || '',
    date: x.date || '', time: x.time || '', dur,
    items: {}, unit: {}, safari: {}, sunit: {}, options: [], oprice: {}, gear: {}, demands: [], pays: [], vehicles: [], ext: {},
    guide: '', contract: false, briefing: false, arrivedAt: null, alerted: {}, after: null, history: [], member: false,
    agentId: agent ? agent.id : '', pct: agent ? +agent.pct || 0 : 0, lang: x.language || '', missing: [], notes: '',
  };
  if (b.phone.length < 8) b.phone = '';
  for (const it of x.items || []) {
    if (!cat.ACT[it.code] || !(it.qty > 0)) continue;
    b.items[it.code] = (b.items[it.code] || 0) + it.qty;
    b.unit[it.code] = priceOf(cat, it.code, dur) ?? 0;
    if (cat.ACT[it.code].gear) b.gear[it.code] = [];
  }
  for (const [k, q] of Object.entries(x.safari || {})) if (cat.SAFARI[k] && q > 0) { b.safari[k] = q; b.sunit[k] = cat.SAFARI[k][1]; }
  // Prix réel de la réservation (en AED) porté par l'activité quand il n'y a qu'une seule ligne
  const aed = !x.currency || /^aed$/i.test(x.currency);
  const lines = [...Object.keys(b.items).map((k) => ['i', k]), ...Object.keys(b.safari).map((k) => ['s', k])];
  if (aed && x.total_price > 0 && lines.length === 1) {
    const [t, k] = lines[0];
    if (t === 'i') b.unit[k] = r2(x.total_price / b.items[k]); else b.sunit[k] = r2(x.total_price / b.safari[k]);
  }
  if (x.paid && aed && x.total_price > 0) b.pays = [{ mode: agent ? 'agent' : 'site', amount: r2(x.total_price), at: dubaiTime(now) }];
  b.notes = [
    x.product_label ? label + ' : ' + x.product_label : '',
    x.guests ? x.guests + ' personne(s)' : '',
    x.total_price > 0 ? 'Prix : ' + x.total_price + ' ' + (x.currency || 'AED') + (x.paid ? ' (payé)' : '') : '',
    x.net_amount > 0 ? 'Net reversé : ' + x.net_amount + ' ' + (x.currency || 'AED') : '',
    x.pickup ? 'Pickup : ' + x.pickup : '',
    x.notes || '',
  ].filter(Boolean).join(' · ');
  if (!b.client) b.missing.push('client');
  if (!b.date) b.missing.push('date');
  if (!b.time) b.missing.push('heure');
  if (!lines.length) b.missing.push('activité');
  b.history.push({ t: dubaiTime(now), x: 'Reçu par e-mail · ' + label + (x.ref ? ' · ' + x.ref : '') + ' · « ' + m.subject.slice(0, 80) + ' »' });
  return b;
}

/* ---------- Relevé de la boîte ---------- */
async function readState(db) { try { return JSON.parse((await db.getSecret('mail_state')) || '{}'); } catch { return {}; } }
const saveState = (db, s) => db.putSecret('mail_state', JSON.stringify(s));

export async function handleMail(m, d, { cat, agents }) {
  const own = (process.env.MAIL_IMAP_USER || '').split('@')[1] || '';
  if (!looksLikeBooking(m, own)) return { result: 'ignoré' };
  let x;
  if (d.claude) {
    x = await d.claude.readEmail({ cat, mail: m, today: dubaiDate(d.now()) });
    if (x.kind === 'not_booking') return { result: 'pas un booking' };
  } else x = readByRules(m);
  const db = d.db;
  if (x.kind === 'cancellation' || x.kind === 'modification') {
    const all = x.ref ? await db.list('booking', { 'data->>mailRef': 'eq.' + x.ref }) : [];
    const b = all[0];
    if (b) {
      const what = x.kind === 'cancellation' ? 'Annulation reçue par e-mail' : 'Modification reçue par e-mail';
      b.mailAlert = { kind: x.kind, at: new Date(d.now()).toISOString(), subject: m.subject, text: (m.text || '').slice(0, 2000) };
      (b.history = b.history || []).push({ t: dubaiTime(d.now()), x: what + ' · « ' + m.subject.slice(0, 80) + ' » · à traiter' });
      await db.put('booking', b.id, b);
      await ping(d, { title: what, body: (b.client || '') + ' · ' + (b.num || ''), url: '/#actions', tag: 'mail-' + b.id });
      return { result: x.kind === 'cancellation' ? 'annulation signalée' : 'modification signalée', bookingId: b.id };
    }
    if (x.kind === 'cancellation') return { result: 'annulation sans booking correspondant' };
  }
  const b = bookingFromMail(x, m, cat, agents, d.now());
  if (await db.get('booking', b.id)) return { result: 'déjà reçu', bookingId: b.id };
  if (x.kind === 'modification') b.notes = 'Modification reçue par e-mail (booking d\'origine introuvable) · ' + b.notes;
  await db.put('booking', b.id, b);
  await ping(d, { title: 'Booking e-mail à valider', body: `${b.client || 'Client à identifier'} · ${b.channel}${b.date ? ' · ' + fmtLong(b.date) : ''}${Object.keys(b.items).length || Object.keys(b.safari).length ? ' · ' + svcLabel(cat, b) : ''}`, url: '/#booking', tag: 'draft-' + b.id });
  return { result: 'booking créé', bookingId: b.id };
}

export async function runMailSync(d, { budgetMs = 22000, connect = connectImap, cfg = mailConfig() } = {}) {
  if (!cfg) return { skipped: 'boîte e-mail non configurée (MAIL_IMAP_USER / MAIL_IMAP_PASSWORD)' };
  const t0 = Date.now();
  const db = d.db;
  const st = await readState(db);
  const out = { checked: 0, created: 0, alerts: 0, ignored: 0, errors: 0, pending: 0 };
  let c;
  try {
    c = await connect(cfg);
    await c.login();
    const { uidvalidity } = await c.select('INBOX');
    if (st.uidvalidity !== uidvalidity) { st.uidvalidity = uidvalidity; st.lastUid = 0; }
    let uids = st.lastUid
      ? (await c.search('UID ' + (st.lastUid + 1) + ':*')).filter((u) => u > st.lastUid)
      : await c.search('SINCE ' + imapDate(d.now() - cfg.lookbackDays * 864e5));
    const max = d.claude ? 6 : 20;
    out.pending = Math.max(0, uids.length - max);
    uids = uids.slice(0, max);
    const cat = uids.length ? await loadCat(db) : null;
    const agents = uids.length ? Object.fromEntries((await db.list('agent')).map((a) => [a.id, a])) : {};
    st.log = st.log || [];
    for (const u of uids) {
      if (Date.now() - t0 > budgetMs) { out.pending += 1; continue; }
      let entry = { at: new Date(d.now()).toISOString(), uid: u };
      try {
        const raw = await c.fetch(u);
        const m = parseMail(raw || '');
        entry = { ...entry, from: m.fromAddr, subject: m.subject.slice(0, 120) };
        const r = await handleMail(m, d, { cat, agents });
        entry.result = r.result; if (r.bookingId) entry.bookingId = r.bookingId;
        if (r.result === 'booking créé') out.created++;
        else if (/signalée/.test(r.result)) out.alerts++;
        else out.ignored++;
      } catch (e) {
        out.errors++; entry.result = 'erreur : ' + e.message.slice(0, 160);
        if (/Claude/.test(e.message)) { st.log.unshift(entry); break; } // on réessaiera ce message au prochain passage
      }
      out.checked++;
      st.lastUid = Math.max(st.lastUid || 0, u);
      st.log.unshift(entry);
    }
    st.log = st.log.slice(0, 30);
    st.lastRun = new Date(d.now()).toISOString(); st.lastError = '';
    await c.logout();
  } catch (e) {
    if (c) c.close();
    st.lastRun = new Date(d.now()).toISOString(); st.lastError = e.message.slice(0, 200);
    await saveState(db, st);
    throw e;
  }
  await saveState(db, st);
  return { ...out, lastUid: st.lastUid };
}

export async function mailStatus(db) {
  const st = await readState(db);
  return { configured: !!mailConfig(), box: (process.env.MAIL_IMAP_USER || '').trim(), lastRun: st.lastRun || null, lastError: st.lastError || '', log: (st.log || []).slice(0, 15) };
}
