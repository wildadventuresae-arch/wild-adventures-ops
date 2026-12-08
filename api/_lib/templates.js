// Modèles WhatsApp (messages hors fenêtre de 24 h) : textes, création et statut via l'API Meta.
// Meta refuse un modèle qui commence ou finit par une variable : chaque texte se termine par une phrase fixe.
export const TEMPLATE_NAMES = {
  confirm: process.env.WA_TPL_CONFIRM || 'wa_booking_confirmation',
  agent: process.env.WA_TPL_AGENT || 'wa_agent_booking',
  feedback: process.env.WA_TPL_FEEDBACK || 'wa_feedback_request',
};
import { bt } from './brand.js';

const T = {
  confirm: {
    ex: ['Sarah', 'Friday 12 December', '15:00', 'Can-Am Maverick X3 · 1h', '650 AED'],
    en: 'Hello {{1}}, your Wild Adventures booking is confirmed ✅\n📅 {{2}} at {{3}}\n🏜️ {{4}}\n💰 Remaining to pay on site: {{5}}\n📍 Wild Adventures, Al Badayer. See you soon!',
    fr: 'Bonjour {{1}}, votre réservation Wild Adventures est confirmée ✅\n📅 {{2}} à {{3}}\n🏜️ {{4}}\n💰 Reste à payer sur place : {{5}}\n📍 Wild Adventures, Al Badayer. À très vite !',
  },
  agent: {
    ex: ['Karim', 'WA-261212-01', 'Sarah Smith', 'vendredi 12 décembre', '15:00', 'Can-Am Maverick X3 · 1h', '260 AED', 'À reverser à Wild : 390 AED'],
    fr: 'Booking confirmé – Wild Adventures\nBonjour {{1}}, {{2}}\nClient : {{3}}\nDate : {{4}} à {{5}}\nActivité : {{6}}\nVotre commission : {{7}}\nSolde : {{8}}\nMerci pour votre confiance !',
    en: 'Booking confirmed – Wild Adventures\nHello {{1}}, {{2}}\nClient: {{3}}\nDate: {{4}} at {{5}}\nActivity: {{6}}\nYour commission: {{7}}\nBalance: {{8}}\nThank you for your trust!',
  },
  feedback: {
    ex: ['Sarah'],
    en: 'Hi {{1}}, thank you for riding with Wild Adventures today! 🏜️ How was your experience? Just reply to this message.',
    fr: "Bonjour {{1}}, merci d'avoir roulé avec Wild Adventures aujourd'hui ! 🏜️ Comment s'est passée votre expérience ? Répondez simplement à ce message.",
  },
};

export function templateDefs(langs = ['en', 'fr']) {
  const out = [];
  for (const key of Object.keys(T)) for (const lang of langs) {
    if (!T[key][lang]) continue;
    out.push({
      name: TEMPLATE_NAMES[key], language: lang, category: 'UTILITY',
      components: [{ type: 'BODY', text: bt(T[key][lang]), example: { body_text: [T[key].ex.map((x) => bt(x))] } }],
    });
  }
  return out;
}

const G = (p) => `https://graph.facebook.com/${process.env.WA_API_VERSION || 'v21.0'}/${p}`;

// L'identifiant du compte WhatsApp Business se lit dans le jeton (granular_scopes).
export async function findWabaId(fetchImpl = fetch) {
  if (process.env.WA_WABA_ID) return process.env.WA_WABA_ID;
  const t = process.env.WA_TOKEN;
  const r = await fetchImpl(G(`debug_token?input_token=${encodeURIComponent(t)}`), { headers: { Authorization: 'Bearer ' + t } });
  const j = await r.json().catch(() => ({}));
  const sc = (j.data?.granular_scopes || []).find((s) => s.scope === 'whatsapp_business_management');
  // Repli : compte WhatsApp Business « Wild Adventures » (portefeuille Elite Concierge Dubai)
  return sc?.target_ids?.[0] || '727205053815956';
}

export async function listTemplates(fetchImpl = fetch) {
  const waba = await findWabaId(fetchImpl);
  const r = await fetchImpl(G(`${waba}/message_templates?fields=name,language,status,category,rejected_reason&limit=200`), { headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('WhatsApp: ' + (j.error?.message || r.status));
  const ours = new Set(Object.values(TEMPLATE_NAMES));
  return (j.data || []).filter((t) => ours.has(t.name)).map(({ name, language, status, category, rejected_reason }) => ({ name, language, status, category, rejected_reason }));
}

export async function createTemplates(fetchImpl = fetch) {
  const waba = await findWabaId(fetchImpl);
  const langs = (process.env.WA_TEMPLATE_LANGS || 'en,fr').split(',').map((s) => s.trim()).filter(Boolean);
  const existing = await listTemplates(fetchImpl).catch(() => []);
  const results = [];
  for (const def of templateDefs(langs)) {
    if (existing.some((t) => t.name === def.name && t.language === def.language && t.status !== 'REJECTED')) {
      results.push({ name: def.name, language: def.language, status: 'déjà créé' });
      continue;
    }
    const r = await fetchImpl(G(`${waba}/message_templates`), {
      method: 'POST', headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(def),
    });
    const j = await r.json().catch(() => ({}));
    results.push({ name: def.name, language: def.language, status: r.ok ? (j.status || 'PENDING') : 'erreur : ' + (j.error?.error_user_msg || j.error?.message || r.status) });
  }
  return results;
}
