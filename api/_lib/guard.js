// Contrôle des prix : avant d'envoyer une réponse de l'agent IA, chaque montant en AED est vérifié.
// Un montant est accepté s'il vient du catalogue (prix × quantité), du total calculé par l'appli pour le booking en cours,
// ou s'il a déjà été écrit dans la conversation (par le client, l'équipe) ou dans les informations saisies dans Réglages.
// Tout autre montant = prix inventé ou erreur de calcul : la réponse n'est pas envoyée telle quelle.
import { calc } from './catalog.js';

const AR = '٠١٢٣٤٥٦٧٨٩', FA = '۰۱۲۳۴۵۶۷۸۹';
const ascii = (s) => String(s || '').replace(/[٠-٩]/g, (c) => AR.indexOf(c)).replace(/[۰-۹]/g, (c) => FA.indexOf(c));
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

export function checkAmounts(reply, ctx) {
  const found = amounts(reply);
  if (!found.length) return { ok: true, bad: [] };
  const ok = allowedAmounts(ctx);
  const bad = found.filter((alts) => !alts.some((n) => ok.has(n))).map((alts) => alts[0]);
  return { ok: bad.length === 0, bad: [...new Set(bad)] };
}
