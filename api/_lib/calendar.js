// Google Agenda par compte de service (aucune dépendance).
// L'agenda doit être partagé avec l'adresse e-mail du compte de service ("Modifier les événements").
import crypto from 'node:crypto';
import { calc, svcLabel, durOf, gearLines, aed } from './catalog.js';
import { bt } from './brand.js';

const b64u = (s) => Buffer.from(s).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

export function signJwt(sa, now = Math.floor(Date.now() / 1000)) {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/calendar', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(sa.private_key).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return head + '.' + claim + '.' + sig;
}

const addMin = (date, time, min) => {
  const t = Date.parse(`${date}T${time}:00Z`) + min * 60000; // heure "murale" de Dubaï
  return new Date(t).toISOString().slice(0, 19);
};

export function eventBody(cat, b, agents = {}) {
  const c = calc(cat, b);
  const ag = b.agentId ? agents[b.agentId] : null;
  const lines = [
    b.num, '📞 ' + (b.phone || '—'),
    ag ? `Agent : ${ag.name} (${c.pct} %)` : 'Canal : ' + (b.channel || '—'),
    'Total : ' + aed(c.total) + ' · reste sur place : ' + aed(c.rest),
    ...((b.options || []).length ? ['Options : ' + b.options.map((k) => cat.OPTIONS[k]?.[0] || k).join(', ')] : []),
    ...((b.demands || []).length ? ['Demandes : ' + b.demands.map((d) => d.tag + (d.detail ? ' (' + d.detail + ')' : '')).join(', ')] : []),
    ...gearLines(cat, b),
    ...(b.notes ? ['Note : ' + b.notes] : []),
  ];
  return {
    summary: `${b.client} · ${svcLabel(cat, b)}${b.member ? ' · member' : ''}`,
    location: bt('Wild Adventures, Al Badayer'),
    description: lines.join('\n'),
    start: { dateTime: addMin(b.date, b.time, 0), timeZone: 'Asia/Dubai' },
    end: { dateTime: addMin(b.date, b.time, durOf(b)), timeZone: 'Asia/Dubai' },
  };
}

// Tolère une clé collée avec des guillemets autour ou des retours à la ligne en trop.
export function parseAccount(raw) {
  let t = String(raw).trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"{') && t.endsWith('}"'))) t = t.slice(1, -1);
  let a;
  try { a = JSON.parse(t); } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT : le contenu collé n\'est pas le fichier JSON complet'); }
  if (!a.client_email || !a.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT : client_email ou private_key manquant');
  a.private_key = a.private_key.replace(/\\n/g, '\n');
  return a;
}

export function makeCalendar({ sa = process.env.GOOGLE_SERVICE_ACCOUNT, calendarId = process.env.GOOGLE_CALENDAR_ID, fetchImpl = fetch } = {}) {
  if (!sa || !calendarId) throw new Error('GOOGLE_SERVICE_ACCOUNT / GOOGLE_CALENDAR_ID manquants');
  const account = typeof sa === 'string' ? parseAccount(sa) : sa;
  let token = null, exp = 0;
  async function auth() {
    if (token && Date.now() < exp) return token;
    const r = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(account) }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Google auth: ' + (j.error_description || j.error || r.status));
    token = j.access_token; exp = Date.now() + (j.expires_in - 60) * 1000;
    return token;
  }
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  async function call(method, path, body) {
    const r = await fetchImpl(base + path, { method, headers: { Authorization: 'Bearer ' + (await auth()), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 404 || r.status === 410) return { gone: true };
    const j = r.status === 204 ? {} : await r.json();
    if (!r.ok) throw new Error('Google Agenda: ' + (j.error?.message || r.status));
    return j;
  }
  return {
    async upsert(cat, b, agents) {
      const body = eventBody(cat, b, agents);
      if (b.calEventId) { const r = await call('PATCH', '/' + encodeURIComponent(b.calEventId), body); if (!r.gone) return r.id; }
      return (await call('POST', '', body)).id;
    },
    async remove(eventId) { if (eventId) await call('DELETE', '/' + encodeURIComponent(eventId)); },
    // Lecture des événements (import des bookings saisis directement dans Google Agenda)
    async list(params = {}) { const q = new URLSearchParams(params).toString(); return call('GET', '?' + q); },
    // Diagnostic : connexion Google + droit d'écrire dans l'agenda
    async check() {
      const r = await fetchImpl(`https://www.googleapis.com/calendar/v3/users/me/calendarList/${encodeURIComponent(calendarId)}`, { headers: { Authorization: 'Bearer ' + (await auth()) } });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return { name: j.summary, role: j.accessRole, robot: account.client_email };
      // Le robot n'a pas encore « accepté » l'agenda partagé : on l'ajoute à sa liste.
      if (r.status === 404) {
        const a = await fetchImpl('https://www.googleapis.com/calendar/v3/users/me/calendarList', { method: 'POST', headers: { Authorization: 'Bearer ' + (await auth()), 'Content-Type': 'application/json' }, body: JSON.stringify({ id: calendarId }) });
        const k = await a.json().catch(() => ({}));
        if (a.ok) return { name: k.summary, role: k.accessRole, robot: account.client_email };
        throw new Error('Agenda introuvable ou non partagé avec ' + account.client_email + ' (' + (k.error?.message || a.status) + ')');
      }
      throw new Error('Google Agenda: ' + (j.error?.message || r.status));
    },
  };
}

// Agenda chargé à la demande : clé Google prise dans Vercel (GOOGLE_SERVICE_ACCOUNT) si elle est valide,
// sinon dans la base (déposée depuis Réglages > Clé Google). null si rien n'est configuré.
export async function loadServiceAccount(db) {
  const env = process.env.GOOGLE_SERVICE_ACCOUNT;
  if (env) { try { return parseAccount(env); } catch { /* clé Vercel invalide : on essaie la base */ } }
  const saved = db && (await db.getSecret('google_service_account'));
  return saved ? parseAccount(saved) : null;
}

export function lazyCalendar(db, { fetchImpl = fetch } = {}) {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  if (!calendarId) return null;
  let real = null;
  const get = async () => {
    if (real) return real;
    const sa = await loadServiceAccount(db);
    if (!sa) throw new Error('Clé Google manquante ou invalide (Réglages > Clé Google)');
    real = makeCalendar({ sa, calendarId, fetchImpl });
    return real;
  };
  return {
    upsert: async (...a) => (await get()).upsert(...a),
    remove: async (...a) => (await get()).remove(...a),
    check: async () => (await get()).check(),
    list: async (...a) => (await get()).list(...a),
  };
}
