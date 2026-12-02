// Réservations du site wildadventures.ae : le site envoie chaque réservation ici,
// elle devient un booking « Site web » (client direct, sans commission) dans l'appli.
import crypto from 'node:crypto';
import { r2, digits, dubaiTime, calc } from './catalog.js';
import { loadCat, confirmBooking, syncBooking, ping } from './agent.js';
import { svcLabel, fmtLong } from './catalog.js';

// Modèles du site → codes de l'appli
export const PLAN_CODES = {
  'sport-2': 'SP2', 'sport-4': 'SP4', 'x3-turbo-2': 'X32', 'x3-turbo-4': 'X34',
  'maverick-r-2': 'MR2', 'maverick-r-4': 'MR4',
  'grizzly-350': 'GRZ', 'outlander-850': 'OUT', 'raptor-700': 'RAP', 'ktm-450': 'KTM',
};
// Safaris du site → lignes safari de l'appli (tarif du site conservé)
export const SAFARI_PLANS = {
  'evening-shared': { adult: 'adult', child: 'child' },
  'night-overnight': { adult: 'adult' },
  'morning-private': 'private',
  'evening-private': 'private',
};
// Extras du site → options de l'appli (toujours 100 % Wild)
export const EXTRA_OPTIONS = { taxi: 'transport', bbq: 'bbq', breakfast: 'breakfast', camera: 'gopro' };

// « 15:00–15:30 pickup » → « 15:00 »
const hhmm = (slot) => { const m = /(\d{1,2}):(\d{2})/.exec(String(slot || '')); return m ? m[1].padStart(2, '0') + ':' + m[2] : ''; };

export const webId = (ref) => 'web-' + String(ref || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);

export function checkSecret(header) {
  const secret = process.env.WEB_BOOKING_SECRET || '';
  const got = String(header || '');
  if (!secret || got.length !== secret.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(secret));
}

/** Transforme la réservation du site en booking de l'appli. Le total payé par le client est conservé à l'identique. */
export function bookingFromWeb(p, cat, now) {
  const id = webId(p.ref);
  const at = dubaiTime(now);
  const b = {
    id, num: String(p.ref || ''), webRef: String(p.ref || ''), status: 'up', source: 'website', channel: 'Site web',
    createdAt: new Date(now).toISOString(), client: String(p.name || '').trim(), phone: p.phone ? '+' + digits(p.phone) : '',
    email: p.email || '', date: p.date || '', time: hhmm(p.slot), dur: +p.minutes || 60,
    items: {}, unit: {}, safari: {}, sunit: {}, options: [], oprice: {}, gear: {}, demands: [], pays: [], vehicles: [], ext: {},
    guide: '', contract: false, briefing: false, arrivedAt: null, alerted: {}, after: null, history: [], member: false,
    agentId: '', pct: 0, lang: p.lang || '', webSummary: p.summary || '', missing: [],
  };

  // Options reconnues : montant exact du site
  let optSum = 0;
  for (const x of p.extras || []) {
    const k = EXTRA_OPTIONS[x.id];
    if (!k || !cat.OPTIONS[k] || !(x.amount > 0)) continue;
    if (!b.options.includes(k)) b.options.push(k);
    b.oprice[k] = r2((b.oprice[k] || 0) + x.amount);
    optSum += x.amount;
  }
  // Le reste (activité, combos, remises −20 % / −5 %) est porté par l'activité
  const target = r2(Math.max(0, (+p.total || 0) - optSum));

  const code = PLAN_CODES[p.planId];
  const saf = SAFARI_PLANS[p.planId];
  if (code && cat.ACT[code]) {
    const v = Math.max(1, +p.vehicles || 1);
    b.items[code] = v;
    b.unit[code] = r2(target / v);
    if (cat.ACT[code].gear) b.gear[code] = [];
  } else if (saf === 'private') {
    b.safari.private = 1;
    b.sunit.private = target;
  } else if (saf) {
    const tiers = p.tierPrices || {};
    const lines = Object.entries(p.guests || {}).filter(([t, n]) => saf[t] && n > 0);
    const siteAct = lines.reduce((s, [t, n]) => s + n * (+tiers[t] || 0), 0);
    const f = siteAct > 0 ? target / siteAct : 0;
    for (const [t, n] of lines) {
      const k = saf[t];
      b.safari[k] = (b.safari[k] || 0) + n;
      b.sunit[k] = r2((+tiers[t] || 0) * f);
    }
    if (!lines.length) { b.status = 'draft'; b.missing = ['activité']; }
  } else {
    // Activité que l'appli ne connaît pas (V8, jetski…) : la réception la complète
    b.status = 'draft';
    b.missing = ['activité'];
  }

  const notes = [
    p.planName && (!code || b.status === 'draft') ? 'Site : ' + p.planName : '',
    p.slot && hhmm(p.slot) !== p.slot ? 'Créneau du site : ' + p.slot : '',
    p.pickup ? 'Pickup : ' + p.pickup : '',
    (p.requests || []).length ? 'À chiffrer sur WhatsApp : ' + p.requests.join(', ') : '',
    p.notes ? 'Note du client : ' + p.notes : '',
    p.payment === 'online' && !p.paid ? 'Paiement en ligne en attente' : '',
  ].filter(Boolean);
  b.notes = notes.join(' · ');
  if (p.paid) b.pays = [{ mode: 'site', amount: r2(+p.total || 0), at }];
  b.history.push({ t: at, x: 'Reçu du site wildadventures.ae · ' + (p.ref || '') + (p.payment === 'online' ? ' · paiement en ligne' : ' · paiement sur place') });
  return b;
}

async function upsertClient(db, b) {
  const d = digits(b.phone);
  if (!d || !b.client) return;
  const list = await db.list('client');
  if (list.some((c) => digits(c.phone) === d)) return;
  const _id = 'web' + d;
  await db.put('client', _id, { _id, name: b.client, phone: b.phone, country: '', member: false, memberSince: '', notes: 'Client du site web' });
}

/** Traite un événement envoyé par le site : created, paid, confirmed, cancelled. */
export async function handleWebEvent(p, d) {
  if (!p || !p.ref) throw Object.assign(new Error('ref manquante'), { status: 400 });
  const db = d.db;
  const id = webId(p.ref);
  const at = dubaiTime(d.now());
  let b = await db.get('booking', id);

  if (p.event === 'created') {
    if (b) return { id, status: 'exists' };
    const cat = await loadCat(db);
    b = bookingFromWeb(p, cat, d.now());
    await db.put('booking', id, b);
    await upsertClient(db, b);
    await ping(d, { title: 'Nouvelle réservation du site', body: `${b.client} · ${b.status === 'draft' ? (p.planName || 'activité à compléter') : svcLabel(cat, b)} · ${fmtLong(b.date)} ${b.time} · ${p.total} AED`, url: '/#booking', tag: 'web-' + b.id });
    if (b.status === 'draft') return { id, status: 'draft' };
    // Paiement sur place : confirmation tout de suite. Paiement en ligne : après le paiement.
    const waitPay = p.payment === 'online' && !p.paid;
    const r = await confirmBooking(id, { notify: !waitPay, by: 'Site web' }, d);
    return { id, status: 'created', ...r };
  }

  if (!b) return { id, status: 'unknown' };
  b.history = b.history || [];

  if (p.event === 'paid') {
    if (!(b.pays || []).some((x) => x.mode === 'site')) {
      const amount = r2(+p.total || 0) || calc(await loadCat(db), b).total;
      b.pays = [...(b.pays || []), { mode: 'site', amount, at }];
    }
    b.notes = String(b.notes || '').replace(/ ?·? ?Paiement en ligne en attente/, '').replace(/^ · /, '');
    b.history.push({ t: at, x: 'Payé en ligne sur le site' });
    await db.put('booking', id, b);
    if (b.status === 'draft') return { id, status: 'paid' };
    const r = await confirmBooking(id, { notify: true, by: 'Site web' }, d);
    return { id, status: 'paid', ...r };
  }

  if (p.event === 'cancelled') {
    if (b.status === 'cancelled') return { id, status: 'cancelled' };
    b.status = 'cancelled';
    b.history.push({ t: at, x: 'Annulé depuis WordPress' });
    await db.put('booking', id, b);
    return { id, status: 'cancelled', ...(await syncBooking(id, {}, d)) };
  }

  if (p.event === 'confirmed') {
    if (b.status === 'cancelled') {
      b.status = 'up';
      b.history.push({ t: at, x: 'Réactivé depuis WordPress' });
      await db.put('booking', id, b);
    }
    return { id, status: 'confirmed', ...(await syncBooking(id, {}, d)) };
  }

  throw Object.assign(new Error('event inconnu'), { status: 400 });
}
