// Portail des agents revendeurs : un lien secret par agent (agent.html?a=ID&k=CLÉ).
// L'agent voit ses clients (sans aucun montant) et signale : client arrivé, client parti, problème.
import crypto from 'node:crypto';
import { loadCat, ping } from './agent.js';
import { dubaiDate, dubaiTime, svcLabel } from './catalog.js';

const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && x.length > 10 && crypto.timingSafeEqual(x, y); };
const dubaiMin = (t) => { const [h, m] = dubaiTime(t).split(':').map(Number); return h * 60 + m; };

async function auth(db, id, key) {
  const a = id && (await db.get('agent', id));
  if (!a || a.archived || !same(a.portalKey, key)) throw Object.assign(new Error('Lien invalide ou expiré'), { status: 403 });
  return a;
}

function statusOf(b, today, nowMin) {
  if (b.status === 'riding') return { k: 'riding', t: 'En sortie' };
  if (b.status === 'done') return { k: 'done', t: 'Terminé' };
  if (b.status === 'noshow') return { k: 'noshow', t: 'Absent' };
  if (b.arrivedAt != null && (b.arrivedDate || b.date) === b.date) return { k: 'arrived', t: 'Arrivé au camp' };
  if (b.date < today || (b.date === today && nowMin > toMin(b.time) + 15)) return { k: 'late', t: 'En retard' };
  return { k: 'up', t: 'À venir' };
}
const toMin = (t) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };

export async function agentPortal(req, d) {
  const u = new URL(req.url, 'http://x');
  const db = d.db, now = d.now(), today = dubaiDate(now), nowMin = dubaiMin(now);
  if (req.method === 'GET') {
    const a = await auth(db, u.searchParams.get('agent'), u.searchParams.get('k'));
    const cat = await loadCat(db);
    const from = dubaiDate(now - 2 * 864e5), to = dubaiDate(now + 30 * 864e5);
    const list = (await db.list('booking', { 'data->>agentId': 'eq.' + a.id }))
      .filter((b) => b.date >= from && b.date <= to && !['draft', 'cancelled'].includes(b.status))
      .sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
    return {
      agent: a.name, today,
      bookings: list.map((b) => ({
        id: b.id, num: b.num, client: b.client, date: b.date, time: b.time, activity: svcLabel(cat, b),
        status: statusOf(b, today, nowMin), guide: b.guide || '', signals: (b.agentSignals || []).slice(-5),
        problem: b.agentProblem && b.agentProblem.open ? b.agentProblem.note : '',
      })),
    };
  }
  const body = d.body || {};
  const a = await auth(db, body.agent, body.k);
  const b = body.id && (await db.get('booking', body.id));
  if (!b || b.agentId !== a.id) throw Object.assign(new Error('Booking introuvable'), { status: 404 });
  const kind = body.kind, note = String(body.note || '').trim().slice(0, 500), at = dubaiTime(now);
  if (!['arrived', 'left', 'problem'].includes(kind)) throw Object.assign(new Error('Action inconnue'), { status: 400 });
  if (kind === 'problem' && !note) throw Object.assign(new Error('Décris le problème'), { status: 400 });
  b.history = b.history || []; b.agentSignals = b.agentSignals || [];
  b.agentSignals.push({ kind, at, d: today, note });
  if (kind === 'arrived') {
    if (b.status === 'up' && b.arrivedAt == null) { b.arrivedAt = nowMin; b.arrivedDate = today; }
    b.history.push({ t: at, x: 'Client arrivé · signalé par l\'agent ' + a.name });
  } else if (kind === 'left') {
    b.leftAt = at;
    b.history.push({ t: at, x: 'Client reparti du camp · signalé par l\'agent ' + a.name });
  } else {
    b.agentProblem = { note, at, d: today, open: true, by: a.name };
    b.history.push({ t: at, x: 'Problème signalé par l\'agent ' + a.name + ' : ' + note });
  }
  await db.put('booking', b.id, b);
  const label = { arrived: 'Client arrivé', left: 'Client reparti', problem: '⚠ Problème' }[kind];
  await ping(d, { title: label + ' · agent ' + a.name, body: b.client + ' · ' + b.time + (note ? ' · ' + note : ''), url: '/#actions', tag: 'agent-' + b.id + '-' + kind });
  return { ok: true };
}
