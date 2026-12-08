// Donne à l'appli l'adresse Supabase et la clé publique (anon). Sans configuration : mode démo.
// Avec ?manifest=1 : manifeste de l'appli installée (nom et icône), selon la marque du projet.
// (Même fichier pour rester sous la limite de 12 fonctions de l'offre gratuite Vercel.)
import { makeDb } from './_lib/db.js';
import { loadServiceAccount } from './_lib/calendar.js';
import { brand } from './_lib/brand.js';
import { mailConfig } from './_lib/mail.js';

function manifest(res) {
  const b = brand();
  const icons = [];
  if (b.icon) icons.push({ src: b.icon, sizes: '192x192', type: 'image/png' });
  if (b.icon512) icons.push({ src: b.icon512, sizes: '512x512', type: 'image/png' });
  res.setHeader('Content-Type', 'application/manifest+json');
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.statusCode = 200;
  res.end(JSON.stringify({
    name: b.name + ' Ops', short_name: (b.short.length <= 9 ? b.short : b.name.split(' ').map((w) => w[0]).join('').toUpperCase()) + ' Ops',
    start_url: '/', display: 'standalone', background_color: '#f8f0e1', theme_color: b.color || '#f25c0f', icons,
  }));
}

export default async function handler(req, res) {
  if (/[?&]manifest=1/.test(req.url || '')) return manifest(res);
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (!url || !key) { res.statusCode = 404; return res.end(JSON.stringify({ demo: true, brand: brand() })); }
  let googleKey = false;
  try { googleKey = !!(await loadServiceAccount(makeDb())); } catch { googleKey = false; }
  res.statusCode = 200;
  res.end(JSON.stringify({
    supabaseUrl: url, supabaseAnonKey: key, brand: brand(),
    features: { whatsapp: !!(process.env.WA_TOKEN && process.env.WA_PHONE_NUMBER_ID), calendar: !!(googleKey && process.env.GOOGLE_CALENDAR_ID), ai: !!process.env.ANTHROPIC_API_KEY, web: !!process.env.WEB_BOOKING_SECRET, mail: !!mailConfig(), mailBox: mailConfig() ? mailConfig().user : '' },
  }));
}
