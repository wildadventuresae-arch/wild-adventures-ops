// Lecture d'un e-mail brut (RFC 822 / MIME) : en-têtes utiles et texte lisible, sans dépendance.

function decodeBytes(bytes, charset = 'utf-8') {
  const cs = String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  try { return new TextDecoder(cs === 'us-ascii' ? 'utf-8' : cs).decode(bytes); } catch { return Buffer.from(bytes).toString('latin1'); }
}

function qpBytes(s, header = false) {
  if (header) s = s.replace(/_/g, ' ');
  s = s.replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.substr(i + 1, 2))) { out.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    else out.push(s.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}

// =?utf-8?B?...?= / =?iso-8859-1?Q?...?=
export function decodeWords(s) {
  return String(s || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, cs, enc, txt) =>
    decodeBytes(enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64') : qpBytes(txt, true), cs));
}

function splitHead(buf) {
  const s = buf.toString('latin1');
  let i = s.indexOf('\r\n\r\n'), sep = 4;
  if (i < 0) { i = s.indexOf('\n\n'); sep = 2; }
  if (i < 0) return { head: s, body: Buffer.alloc(0) };
  return { head: s.slice(0, i), body: buf.subarray(i + sep) };
}

function parseHeaders(head) {
  const h = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([^:\s]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (!(k in h)) h[k] = m[2];
  }
  return h;
}

const param = (v, name) => { const m = new RegExp(name + '\\s*=\\s*("([^"]*)"|[^;\\s]+)', 'i').exec(v || ''); return m ? (m[2] ?? m[1]) : ''; };

function bodyText(body, h) {
  const enc = (h['content-transfer-encoding'] || '').toLowerCase().trim();
  const cs = param(h['content-type'], 'charset') || 'utf-8';
  let bytes;
  if (enc === 'base64') bytes = Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  else if (enc === 'quoted-printable') bytes = qpBytes(body.toString('latin1'));
  else bytes = body;
  return decodeBytes(bytes, cs);
}

export function htmlToText(html) {
  return String(html)
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|table|section)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' \t ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Parcourt les parties : garde le premier text/plain et le premier text/html.
function walk(buf, out, depth = 0) {
  const { head, body } = splitHead(buf);
  const h = parseHeaders(head);
  const ct = (h['content-type'] || 'text/plain').toLowerCase();
  if (ct.startsWith('multipart/') && depth < 6) {
    const b = param(h['content-type'], 'boundary');
    if (!b) return h;
    const s = body.toString('latin1');
    const chunks = s.split('--' + b);
    for (const c of chunks.slice(1)) {
      if (c.startsWith('--')) break;
      walk(Buffer.from(c.replace(/^\r?\n/, ''), 'latin1'), out, depth + 1);
    }
    return h;
  }
  if (/attachment/i.test(h['content-disposition'] || '')) return h;
  if (ct.startsWith('text/plain') && out.plain == null) out.plain = bodyText(body, h);
  else if (ct.startsWith('text/html') && out.html == null) out.html = bodyText(body, h);
  return h;
}

export function parseMail(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'latin1');
  const out = {};
  const h = walk(buf, out);
  const from = decodeWords(h.from || '');
  const addr = (/<([^>]+)>/.exec(from) || [, from])[1].trim().toLowerCase();
  // Le texte brut de certains outils est vide ou réduit à un lien : on prend alors le HTML.
  const plain = (out.plain || '').trim();
  const text = plain.length > 80 || !out.html ? plain : htmlToText(out.html);
  return {
    from, fromAddr: addr, fromName: from.replace(/<[^>]*>/, '').replace(/"/g, '').trim(),
    to: decodeWords(h.to || ''), replyTo: decodeWords(h['reply-to'] || ''),
    subject: decodeWords(h.subject || '').trim(), date: h.date || '',
    messageId: (h['message-id'] || '').trim(), text: text.replace(/\r/g, ''),
  };
}
