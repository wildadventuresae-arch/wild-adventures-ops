// Client IMAP minimal (lecture seule), sans dépendance : connexion TLS, LOGIN, SELECT, UID SEARCH, UID FETCH.
// Sert à relever la boîte de réservation (ex. info@thekingofdesert.com chez Hostinger).
import tls from 'node:tls';
import net from 'node:net';

const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

export function connectImap({ host, port = 993, user, pass, secure = true, timeout = 20000 }) {
  return new Promise((resolve, reject) => {
    const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    let buf = Buffer.alloc(0);
    let waiter = null; // { tag, lines, resolve, reject }
    let greeted = false;
    let n = 0;
    sock.setTimeout(timeout, () => { sock.destroy(new Error('IMAP : délai dépassé')); });
    sock.on('error', (e) => { if (waiter) waiter.reject(e); else reject(e); });

    // Découpe le flux en réponses : une ligne, ou une ligne suivie de littéraux {n}.
    function pump() {
      for (;;) {
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        let line = buf.subarray(0, nl).toString('latin1');
        let end = nl + 2;
        const parts = [];
        let m;
        while ((m = /\{(\d+)\}$/.exec(line))) {
          const len = +m[1];
          if (buf.length < end + len) return; // littéral incomplet
          parts.push({ line, lit: buf.subarray(end, end + len) });
          end += len;
          const nl2 = buf.indexOf('\r\n', end);
          if (nl2 < 0) return;
          line = buf.subarray(end, nl2).toString('latin1');
          end = nl2 + 2;
        }
        buf = buf.subarray(end);
        onResponse({ parts, tail: line });
      }
    }
    function onResponse(r) {
      const first = r.parts.length ? r.parts[0].line : r.tail;
      if (!greeted) {
        greeted = true;
        if (/^\* (OK|PREAUTH)/i.test(first)) resolve(api); else reject(new Error('IMAP : accueil refusé'));
        return;
      }
      if (!waiter) return;
      const tagged = !r.parts.length && r.tail.startsWith(waiter.tag + ' ');
      if (!tagged) { waiter.lines.push(r); return; }
      const w = waiter; waiter = null;
      if (/^\S+ OK/i.test(r.tail)) w.resolve(w.lines);
      else w.reject(new Error('IMAP : ' + r.tail.replace(/^\S+\s+/, '').slice(0, 200)));
    }
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); pump(); });

    function cmd(text) {
      return new Promise((res, rej) => {
        const tag = 'A' + (++n);
        waiter = { tag, lines: [], resolve: res, reject: rej };
        sock.write(tag + ' ' + text + '\r\n');
      });
    }

    const api = {
      async login() { await cmd('LOGIN ' + q(user) + ' ' + q(pass)); },
      async select(box = 'INBOX') {
        const lines = await cmd('SELECT ' + q(box));
        const v = lines.map((l) => l.tail).join('\n').match(/UIDVALIDITY (\d+)/i);
        return { uidvalidity: v ? +v[1] : 0 };
      },
      async search(criteria) {
        const lines = await cmd('UID SEARCH ' + criteria);
        const s = lines.map((l) => l.tail).find((t) => /^\* SEARCH/i.test(t)) || '';
        return s.replace(/^\* SEARCH/i, '').trim().split(/\s+/).filter(Boolean).map(Number).sort((a, b) => a - b);
      },
      // Message complet (sans le marquer comme lu).
      async fetch(uid) {
        const lines = await cmd('UID FETCH ' + uid + ' (UID BODY.PEEK[])');
        for (const l of lines) for (const p of l.parts) if (/BODY\[\]/i.test(p.line)) return p.lit;
        return null;
      },
      async logout() { try { await cmd('LOGOUT'); } catch { /* fermeture */ } sock.end(); },
      close() { sock.destroy(); },
    };
  });
}

// Date IMAP : 08-Dec-2026
export function imapDate(t) {
  const d = new Date(t);
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return String(d.getUTCDate()).padStart(2, '0') + '-' + M[d.getUTCMonth()] + '-' + d.getUTCFullYear();
}
