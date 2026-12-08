// Donne à l'appli l'adresse Supabase et la clé publique (anon). Sans configuration : mode démo.
import { makeDb } from './_lib/db.js';
import { loadServiceAccount } from './_lib/calendar.js';
import { brand } from './_lib/brand.js';

export default async function handler(req, res) {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (!url || !key) { res.statusCode = 404; return res.end(JSON.stringify({ demo: true, brand: brand() })); }
  let googleKey = false;
  try { googleKey = !!(await loadServiceAccount(makeDb())); } catch { googleKey = false; }
  res.statusCode = 200;
  res.end(JSON.stringify({
    supabaseUrl: url, supabaseAnonKey: key, brand: brand(),
    features: { whatsapp: !!(process.env.WA_TOKEN && process.env.WA_PHONE_NUMBER_ID), calendar: !!(googleKey && process.env.GOOGLE_CALENDAR_ID), ai: !!process.env.ANTHROPIC_API_KEY, web: !!process.env.WEB_BOOKING_SECRET },
  }));
}
