// Contrôle des prix : avant d'envoyer une réponse de l'agent IA, chaque montant en AED est vérifié.
// Un montant est accepté s'il vient du catalogue (prix × quantité), du total calculé par l'appli pour le booking en cours,
// ou s'il a déjà été écrit dans la conversation (par le client, l'équipe) ou dans les informations saisies dans Réglages.
// ou encore s'il est la somme de montants vérifiés écrits dans la même réponse.
// Tout autre montant = prix inventé ou erreur de calcul : la réponse n'est pas envoyée telle quelle.
import { calc } from './catalog.js';

const AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹';
const ascii = (s) => String(s || '').replace(/[٠-٩]/g, (c) => AR.indexOf(c)).replace(/[۰-۹]/g, (c) => FA.indexOf(c)).replace(/\u066c/g, ',').replace(/\u066b/g, '.'); // chiffres et séparateurs arabes
const LOCAL = 'د\\.?\\s?إ|درهم|дирхам[а-я]*|迪拉姆';
const AFTER = '(?:(?:AED|DHS?|dirhams?)\\b|' + LOCAL + ')'; // devise après le nombre
const BEFORE = '(?:\\b(?:AED|DHS?|dirhams?)|' + LOCAL + ')'; // devise avant le nombre
const NUM = '(\\d{1,3}(?:[ \\u00a0\\u202f.,]\\d{3})+|\\d+)((?:[.,]\\d{1,2})?)';
const toNum = (int, dec) => +(int.replace(/[^\d]/g, '') + (dec ? '.' + dec.slice(1) : ''));

// Montants écrits à côté d'une devise. Chaque entrée : valeurs possibles (« 2 300 AED » = 2300, ou 300 après un « 2 » de quantité).
export function amounts(text) {
  const t = ascii(text);
  const out = [];
  const add = (int, dec) => {
    const full = toNum(int, dec);
    const last = int.split(/[ \u00a0\u202f]/).pop();
    out.push(last !== int && /^\d{3}$/.test(last) ? [full, toNum(last, dec)] : [full]);
  };
  // Une seule passe : dans « 1,800 AED 1 h », la devise appartient au nombre qui la précède, pas au « 1 » qui suit.
  for (const m of t.matchAll(new RegExp(NUM + '\\s*' + AFTER + '|' + BEFORE + '\\s*:?\\s*' + NUM, 'giu'))) add(m[1] ?? m[3], m[1] != null ? m[2] : m[4]);
  return out;
}

// Tous les nombres d'un texte (prix cités par le client ou l'équipe, budget annoncé…).
function numbersIn(text) {
  const out = new Set();
  for (const m of ascii(text).matchAll(new RegExp(NUM, 'g'))) {
    out.add(toNum(m[1], m[2]));
    const parts = m[1].split(/[ \u00a0\u202f]/); // « 2 300 » : 2300, ou une quantité suivie d'un prix
    if (parts.length > 1) for (const part of parts) out.add(toNum(part, ''));
  }
  return out;
}

export function allowedAmounts({ cat, pseudo, texts = [] }) {
  const ok = new Set([0]);
  const prices = new Set();
  for (const a of Object.values(cat.ACT || {})) for (const v of Object.values(a.p || {})) if (v !== '' && v != null && +v > 0) prices.add(+v);
  for (const v of Object.values(cat.SAFARI || {})) if (+v[1] > 0) prices.add(+v[1]);
  for (const v of Object.values(cat.OPTIONS || {})) if (+v[1] > 0) prices.add(+v[1]);
  for (const p of prices) for (let q = 1; q <= 40; q++) ok.add(Math.round(p * q * 100) / 100);
  if (pseudo) { const c = calc(cat, pseudo); for (const v of [c.act, c.actNet, c.opt, c.total, c.rest, c.paid]) ok.add(v); }
  for (const t of texts) for (const n of numbersIn(t)) ok.add(n);
  return ok;
}

// Calculs écrits dans la réponse : « 3 × 1,800 AED = 5,400 AED », « 3,600 AED + 500 AED = 4,100 AED ».
// Le résultat annoncé doit être le bon, même quand il ressemble à un prix du catalogue.
export function arithmeticErrors(text) {
  const t = ascii(text);
  const num = new RegExp(NUM, 'g');
  const first = (seg) => { const m = new RegExp('^[^\\d]{0,12}' + NUM).exec(seg); return m ? toNum(m[1], m[2]) : null; };
  const last = (seg) => { const all = [...seg.matchAll(num)]; const m = all[all.length - 1]; return m ? toNum(m[1], m[2]) : null; };
  const bad = [];
  const parts = t.split('=');
  for (let i = 1; i < parts.length; i++) {
    const res = first(parts[i]);
    if (res == null) continue;
    const left = parts[i - 1].split(/[.!?\n;:(]/).pop() || '';
    const mul = new RegExp('(\\d{1,3})\\s*[×x*]\\s*' + NUM).exec(left) || null;
    const mulR = mul ? null : new RegExp(NUM + '\\s*(?:AED)?\\s*[×x*]\\s*(\\d{1,3})(?![\\d.,])').exec(left);
    let expect = null;
    if (mul) expect = +mul[1] * toNum(mul[2], mul[3]);
    else if (mulR) expect = toNum(mulR[1], mulR[2]) * +mulR[3];
    else if (left.includes('+')) { const terms = left.split('+').map(last); if (terms.length >= 2 && terms.every((n) => n != null)) expect = terms.reduce((a, b) => a + b, 0); }
    if (expect != null && Math.abs(expect - res) > 0.01) bad.push(res);
  }
  return bad;
}

export function checkAmounts(reply, ctx) {
  const found = amounts(reply);
  const wrong = arithmeticErrors(reply);
  if (!found.length) return { ok: wrong.length === 0, bad: wrong };
  const ok = allowedAmounts(ctx);
  let bad = found.filter((alts) => !alts.some((n) => ok.has(n))).map((alts) => alts[0]);
  // Un total peut aussi être la somme de montants vérifiés écrits dans la même réponse (3,600 AED + 500 AED = 4,100 AED).
  const parts = [...new Set(found.flat().filter((n) => n > 0 && ok.has(n)))].slice(0, 12);
  if (bad.length && parts.length >= 2) {
    const sums = new Set();
    for (let mask = 3; mask < 1 << parts.length; mask++) {
      if (!(mask & (mask - 1))) continue; // au moins deux montants
      let t = 0;
      for (let i = 0; i < parts.length; i++) if (mask & (1 << i)) t += parts[i];
      sums.add(Math.round(t * 100) / 100);
    }
    bad = bad.filter((n) => !sums.has(n));
  }
  bad = [...new Set([...bad, ...wrong])];
  return { ok: bad.length === 0, bad };
}
