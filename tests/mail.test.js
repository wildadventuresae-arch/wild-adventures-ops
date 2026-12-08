import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { memDb } from '../api/_lib/db.js';
import { parseMail } from '../api/_lib/mime.js';
import { connectImap } from '../api/_lib/imap.js';
import { runMailSync, looksLikeBooking, readByRules, handleMail } from '../api/_lib/mail.js';

const NOW = Date.parse('2026-12-08T10:00:00Z');
const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

const GYG = crlf(`From: GetYourGuide <supplier@notification.getyourguide.com>
To: info@thekingofdesert.com
Subject: =?UTF-8?Q?New_booking_=E2=80=93_Dune_Buggy_Tour_=E2=80=93_GYG6A2B9XYZ1?=
Message-ID: <gyg-1@getyourguide.com>
Date: Mon, 08 Dec 2026 09:12:00 +0000
MIME-Version: 1.0
Content-Type: multipart/alternative; boundary="b1"

--b1
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

Hi King of Desert, you have a new booking!
Booking reference: GYG6A2B9XYZ1
Product: Dune Buggy Tour =E2=80=93 2 seater, 1 hour
Date: 12 December 2026
Time: 3:30 PM
Lead traveler: Anna M=C3=BCller
Phone: +49 151 2345 6789
Participants: 2 adults
Price: AED 650.00
--b1--
`);

const SITE = crlf(`From: King of Desert <no-reply@thekingofdesert.com>
To: info@thekingofdesert.com
Subject: Nouvelle réservation #1042
Message-ID: <site-1042@thekingofdesert.com>
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: base64

${Buffer.from('<html><body><h1>Nouvelle réservation</h1><table><tr><td>Nom</td><td>Karim Benali</td></tr><tr><td>Téléphone</td><td>+971 50 111 2233</td></tr><tr><td>Date</td><td>14/12/2026</td></tr><tr><td>Heure</td><td>16:00</td></tr><tr><td>Activité</td><td>Quad 1h</td></tr></table><p>Paiement reçu : 450 AED</p></body></html>').toString('base64').replace(/(.{76})/g, '$1\n')}
`);

const NEWS = crlf(`From: Viator Marketing <news@viator.com>
Subject: Our newsletter: 5 tips for winter
Message-ID: <n1@viator.com>
Content-Type: text/plain

Unsubscribe from our newsletter anytime.
`);

const CANCEL = crlf(`From: GetYourGuide <supplier@notification.getyourguide.com>
Subject: Booking cancelled - GYG6A2B9XYZ1
Message-ID: <gyg-2@getyourguide.com>
Content-Type: text/plain

The booking GYG6A2B9XYZ1 (Anna Müller) has been cancelled by the customer.
`);

test('lecture MIME : en-tête encodé, quoted-printable, HTML en base64', () => {
  const g = parseMail(Buffer.from(GYG, 'latin1'));
  assert.equal(g.fromAddr, 'supplier@notification.getyourguide.com');
  assert.match(g.subject, /New booking – Dune Buggy Tour – GYG6A2B9XYZ1/);
  assert.match(g.text, /Anna Müller/);
  const s = parseMail(Buffer.from(SITE, 'latin1'));
  assert.match(s.text, /Karim Benali/);
  assert.match(s.text, /14\/12\/2026/);
});

test('tri : bookings oui, newsletter non', () => {
  assert.equal(looksLikeBooking(parseMail(GYG), 'thekingofdesert.com'), true);
  assert.equal(looksLikeBooking(parseMail(SITE), 'thekingofdesert.com'), true);
  assert.equal(looksLikeBooking(parseMail(NEWS), 'thekingofdesert.com'), false);
});

test('lecture par règles (sans agent IA)', () => {
  const x = readByRules(parseMail(GYG));
  assert.equal(x.source, 'getyourguide'); assert.equal(x.ref, 'GYG6A2B9XYZ1');
  assert.equal(x.client_name, 'Anna Müller'); assert.equal(x.date, '2026-12-12'); assert.equal(x.time, '15:30');
  assert.equal(x.guests, 2); assert.equal(x.total_price, 650); assert.equal(x.currency, 'AED');
  const y = readByRules(parseMail(SITE));
  assert.equal(y.source, 'website'); assert.equal(y.ref, '1042');
  assert.equal(y.client_name, 'Karim Benali'); assert.equal(y.date, '2026-12-14'); assert.equal(y.time, '16:00');
});

// Faux serveur IMAP (sans TLS) avec trois messages.
function fakeImap(msgs) {
  const srv = net.createServer((s) => {
    s.write('* OK fake ready\r\n');
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const [tag, ...rest] = line.split(' ');
        const c = rest.join(' ');
        if (/^LOGIN "info@thekingofdesert.com" "secret"/.test(c)) s.write(tag + ' OK logged\r\n');
        else if (/^LOGIN/.test(c)) s.write(tag + ' NO [AUTHENTICATIONFAILED] Invalid credentials\r\n');
        else if (/^SELECT/.test(c)) s.write('* 3 EXISTS\r\n* OK [UIDVALIDITY 77] ok\r\n' + tag + ' OK [READ-WRITE] done\r\n');
        else if (/^UID SEARCH/.test(c)) {
          const m = /UID (\d+):\*/.exec(c);
          const ids = Object.keys(msgs).map(Number).filter((u) => !m || u >= +m[1]);
          s.write('* SEARCH ' + (ids.length ? ids.join(' ') : String(Math.max(...Object.keys(msgs).map(Number)))) + '\r\n' + tag + ' OK\r\n');
        } else if (/^UID FETCH (\d+)/.test(c)) {
          const u = +/^UID FETCH (\d+)/.exec(c)[1];
          const body = Buffer.from(msgs[u], 'latin1');
          s.write(`* ${u} FETCH (UID ${u} BODY[] {${body.length}}\r\n`); s.write(body); s.write(')\r\n' + tag + ' OK\r\n');
        } else if (/^LOGOUT/.test(c)) { s.write('* BYE\r\n' + tag + ' OK\r\n'); s.end(); }
        else s.write(tag + ' BAD\r\n');
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

test('relevé complet : 2 bookings à valider, newsletter ignorée, pas de doublon, annulation signalée', async () => {
  const msgs = { 11: GYG, 12: NEWS, 13: SITE };
  const srv = await fakeImap(msgs);
  const cfg = { host: '127.0.0.1', port: srv.address().port, user: 'info@thekingofdesert.com', pass: 'secret', secure: false, lookbackDays: 3 };
  process.env.MAIL_IMAP_USER = 'info@thekingofdesert.com';
  const db = memDb({ doc: { config: {} }, agent: { g1: { id: 'g1', name: 'GetYourGuide', pct: 25 } } });
  const pings = [];
  const d = { db, now: () => NOW, claude: null };
  const r = await runMailSync(d, { cfg });
  assert.equal(r.created, 2); assert.equal(r.ignored, 1); assert.equal(r.errors, 0); assert.equal(r.lastUid, 13);
  const bs = await db.list('booking');
  assert.equal(bs.length, 2);
  const g = bs.find((b) => b.mailRef === 'GYG6A2B9XYZ1');
  assert.equal(g.status, 'draft'); assert.equal(g.source, 'email'); assert.equal(g.channel, 'GetYourGuide');
  assert.equal(g.agentId, 'g1'); assert.equal(g.pct, 25);
  assert.equal(g.client, 'Anna Müller'); assert.equal(g.date, '2026-12-12'); assert.equal(g.time, '15:30');
  assert.ok(g.missing.includes('activité'));            // sans IA : l'activité est à choisir
  assert.match(g.notes, /650/);
  const s = bs.find((b) => b.channel === 'Site web');
  assert.equal(s.client, 'Karim Benali'); assert.equal(s.phone, '+971501112233');

  // second passage : rien de neuf
  const r2 = await runMailSync(d, { cfg });
  assert.equal(r2.checked, 0); assert.equal((await db.list('booking')).length, 2);

  // nouvel e-mail d'annulation pour le booking GYG
  msgs[14] = CANCEL;
  const r3 = await runMailSync(d, { cfg });
  assert.equal(r3.alerts, 1);
  const g2 = await db.get('booking', g.id);
  assert.equal(g2.mailAlert.kind, 'cancellation');
  assert.equal(g2.status, 'draft');                    // jamais annulé tout seul
  assert.equal(pings.length, 0);

  // mauvais mot de passe : erreur claire, enregistrée
  await assert.rejects(runMailSync(d, { cfg: { ...cfg, pass: 'nope' } }), /Invalid credentials/);
  assert.match(JSON.parse(await db.getSecret('mail_state')).lastError, /Invalid credentials/);
  srv.close();
});

test('avec agent IA : produit associé au catalogue, prix réel conservé', async () => {
  process.env.MAIL_IMAP_USER = 'info@thekingofdesert.com';
  const db = memDb({ doc: { config: {} } });
  const claude = { readEmail: async () => ({ kind: 'new_booking', source: 'getyourguide', ref: 'GYG6A2B9XYZ1', client_name: 'Anna Müller', date: '2026-12-12', time: '15:30', duration_hours: 1, items: [{ code: 'X32', qty: 1 }], total_price: 650, currency: 'AED', paid: true }) };
  const r = await handleMail(parseMail(GYG), { db, now: () => NOW, claude }, { cat: (await import('../api/_lib/catalog.js')).withDefaults({}), agents: {} });
  assert.equal(r.result, 'booking créé');
  const b = await db.get('booking', r.bookingId);
  assert.deepEqual(b.items, { X32: 1 }); assert.equal(b.unit.X32, 650);
  assert.deepEqual(b.missing, []);
  assert.equal(b.pays[0].amount, 650);
});
