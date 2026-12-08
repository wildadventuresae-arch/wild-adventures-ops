import { brand } from './brand.js';
// Agent IA (Claude) : lit les messages WhatsApp et renvoie une décision structurée.
// Appel direct de l'API Messages, sans dépendance.

const API = 'https://api.anthropic.com/v1/messages';

export function makeClaude({ apiKey = process.env.ANTHROPIC_API_KEY, model = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY manquant');
  async function tool(system, messages, toolDef) {
    const r = await fetchImpl(API, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 1200, system, messages, tools: [toolDef], tool_choice: { type: 'tool', name: toolDef.name } }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Claude: ' + (j.error?.message || r.status));
    const use = (j.content || []).find((c) => c.type === 'tool_use');
    if (!use) throw new Error('Claude: pas de décision');
    return use.input;
  }
  return {
    decide: (ctx) => tool(decideSystem(ctx), toMessages(ctx), decideTool(ctx.cat)),
    classifyFeedback: (ctx) => tool(feedbackSystem(ctx), [{ role: 'user', content: ctx.text }], FEEDBACK_TOOL),
    readEmail: (ctx) => tool(emailSystem(ctx), [{ role: 'user', content: emailContent(ctx.mail) }], emailTool()),
  };
}

function catalogText(cat) {
  const acts = Object.entries(cat.ACT).filter(([, a]) => !a.off).map(([k, a]) => `- ${k}: ${a.name} (${a.tier}) — ${[[30, '30min'], [60, '1h'], [120, '2h']].filter(([d]) => a.p?.[d] != null && a.p[d] !== '').map(([d, l]) => l + ' ' + a.p[d] + ' AED').join(', ') || 'price on request'}`).join('\n');
  const saf = Object.entries(cat.SAFARI).map(([k, [n, p]]) => `- ${k}: ${n} — ${p} AED`).join('\n');
  const opt = Object.entries(cat.OPTIONS).map(([k, [n, p]]) => `- ${k}: ${n} — ${p} AED`).join('\n');
  return `Vehicles (code: name — price per vehicle):\n${acts}\nDesert safari (per person unless private car):\n${saf}\nOptions (extras):\n${opt}\nAll buggies include refreshment, protection, music and sandboard. Quads/bikes include refreshment and protection. Minimum driver age 16. Base: Wild Adventures, Al Badayer (Dubai).`;
}

function decideSystem(ctx) {
  const who = ctx.role === 'agent'
    ? `The sender is a registered PARTNER AGENT: "${ctx.agent.name}" (commission ${ctx.agent.pct}%). Agents send bookings for their own customers. Be brief and professional. The agent may give the price they sold and the amount the customer paid them ("paid_to_agent"). Customer phone is optional.`
    : `The sender is a DIRECT CUSTOMER (no agent, no commission). Their WhatsApp name is "${ctx.name || 'unknown'}" and their phone is the sender number. Be warm and welcoming.`;
  return `You are the WhatsApp booking assistant of ${brand().name}, a desert activities company in Dubai (buggies, quads, dirt bikes, desert safaris).
${who}
Today in Dubai: ${ctx.today} (${ctx.weekday}), current time ${ctx.time}.

${catalogText(ctx.cat)}

Your job:
1. Understand the message (and the conversation so far) and extract booking details into the decide tool.
2. Essential details for a booking: customer name, date, time, at least one activity with quantity. Duration is 1 hour unless 2 hours is mentioned.
3. If essentials are missing, list them in "missing" and write a short reply asking ONLY for them.
4. When the booking request is complete, reply that you received it and that the team will confirm availability shortly. NEVER say the booking is confirmed: a team member validates every booking.
5. Questions about prices or activities: answer from the catalog above only. Never invent prices, availability or policies.
6. Anything else (complaints, cancellations, refunds, complex requests, voice notes): reply politely that a team member will answer, and set needs_human=true.
7. Reply in the sender's language (set "language" to its ISO code: en, fr, ru, ar, de…). Keep replies short (1–4 lines), friendly, no markdown headings.
8. Convert relative dates ("tomorrow", "Saturday") to YYYY-MM-DD and times to 24h HH:MM.
${ctx.draft ? `\nA booking draft is already open for this conversation; update it with any new details (intent update_booking):\n${JSON.stringify(ctx.draft)}` : ''}`;
}

function toMessages(ctx) {
  const msgs = (ctx.history || []).map((h) => ({ role: h.r === 'user' ? 'user' : 'assistant', content: h.t || '…' }));
  // l'API exige une alternance qui commence par "user"
  const out = [];
  for (const m of msgs) { if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += '\n' + m.content; else out.push({ ...m }); }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length) out.push({ role: 'user', content: ctx.text || '' });
  return out;
}

function decideTool(cat) {
  return {
    name: 'decide',
    description: 'Record what to do with the incoming WhatsApp message.',
    input_schema: {
      type: 'object',
      properties: {
        intent: { type: 'string', enum: ['new_booking', 'update_booking', 'question', 'cancel_request', 'other'] },
        language: { type: 'string', description: 'ISO 639-1 code of the sender language' },
        reply: { type: 'string', description: 'Message to send back to the sender' },
        booking: {
          type: 'object',
          properties: {
            client_name: { type: 'string' },
            client_phone: { type: 'string' },
            date: { type: 'string', description: 'YYYY-MM-DD' },
            time: { type: 'string', description: 'HH:MM 24h' },
            duration_hours: { type: 'integer', enum: [1, 2] },
            items: { type: 'array', items: { type: 'object', properties: { code: { type: 'string', enum: Object.keys(cat.ACT) }, qty: { type: 'integer' }, unit_price: { type: 'number', description: 'Only if the agent states a specific price per vehicle' } }, required: ['code', 'qty'] } },
            safari: { type: 'object', properties: Object.fromEntries(Object.keys(cat.SAFARI).map((k) => [k, { type: 'integer' }])) },
            options: { type: 'array', items: { type: 'string', enum: Object.keys(cat.OPTIONS) } },
            demands: { type: 'array', items: { type: 'string' }, description: 'Special requests: beginner, child, birthday, baby seat…' },
            paid_to_agent: { type: 'number', description: 'Amount the customer already paid to the agent, in AED' },
            notes: { type: 'string' },
          },
        },
        missing: { type: 'array', items: { type: 'string', enum: ['client_name', 'date', 'time', 'activity', 'quantity'] } },
        needs_human: { type: 'boolean' },
      },
      required: ['intent', 'language', 'reply', 'missing', 'needs_human'],
    },
  };
}

function feedbackSystem(ctx) {
  return `You read a customer's answer to "How was your experience with ${brand().name} today?" (desert buggy/quad/safari tour in Dubai).
Classify the sentiment: positive (happy, great, amazing, thumbs up…), neutral (ok, fine, mixed), negative (problem, unhappy, complaint).
Write a short reply in the customer's language (${ctx.lang || 'detect it'}): if positive, thank them warmly (do NOT include any link, it is added automatically); if neutral or negative, apologise sincerely and say the manager will contact them personally. 1–3 lines, no markdown.`;
}

const FEEDBACK_TOOL = {
  name: 'classify_feedback',
  description: 'Classify the customer feedback and write the reply.',
  input_schema: {
    type: 'object',
    properties: {
      sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
      language: { type: 'string' },
      reply: { type: 'string' },
    },
    required: ['sentiment', 'language', 'reply'],
  },
};

// Lecture d'un e-mail de réservation (site, GetYourGuide, Viator…) : rien n'est envoyé au client, l'équipe valide.
function emailSystem(ctx) {
  return `You read e-mails received by ${brand().name}, a desert activities company in Dubai (buggies, quads, dirt bikes, desert safaris), and extract booking information into the read_email tool.
Today in Dubai: ${ctx.today}.

${catalogText(ctx.cat)}

Rules:
1. kind: "new_booking" for a new reservation/order confirmation, "modification" if an existing booking changes, "cancellation" if it is cancelled, "not_booking" for anything else (newsletters, invoices from suppliers, reviews, payouts, marketing, questions).
2. source: who sent the booking (website, getyourguide, viator, tripadvisor, klook, headout, musement, civitatis, other).
3. ref: the booking/order reference exactly as written (e.g. GYG6A2B9XYZ, BR-123456789, order number).
4. Map the product to catalog codes in items (vehicles) or safari (per person). Only use codes from the catalog. If you cannot map it with confidence, leave items empty and describe the product in product_label.
5. Dates YYYY-MM-DD, times HH:MM 24h (Dubai time). duration_hours 1 unless 2 hours (or 30 minutes → 0.5) is stated.
6. total_price = price paid or to be paid by the customer for this booking, in the stated currency. net_amount = amount the company will receive from the platform, if stated. paid = true only if the e-mail says it is already paid (online payment / prepaid platform booking).
7. Never invent anything: leave a field out when it is not in the e-mail.`;
}

function emailContent(m) {
  return `From: ${m.from}\nReply-To: ${m.replyTo || ''}\nSubject: ${m.subject}\nDate: ${m.date}\n\n${String(m.text || '').slice(0, 12000)}`;
}

function emailTool() {
  return {
    name: 'read_email',
    description: 'Record what this e-mail contains.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['new_booking', 'modification', 'cancellation', 'not_booking'] },
        source: { type: 'string' },
        ref: { type: 'string' },
        client_name: { type: 'string' },
        client_phone: { type: 'string' },
        client_email: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        time: { type: 'string', description: 'HH:MM 24h' },
        duration_hours: { type: 'number', enum: [0.5, 1, 2] },
        items: { type: 'array', items: { type: 'object', properties: { code: { type: 'string' }, qty: { type: 'integer' } }, required: ['code', 'qty'] } },
        safari: { type: 'object', description: 'safari code -> number of people (or 1 for a private car)', additionalProperties: { type: 'integer' } },
        guests: { type: 'integer' },
        product_label: { type: 'string', description: 'Product/option name as written in the e-mail' },
        total_price: { type: 'number' },
        net_amount: { type: 'number' },
        currency: { type: 'string' },
        paid: { type: 'boolean' },
        pickup: { type: 'string' },
        language: { type: 'string' },
        notes: { type: 'string', description: 'Special requests or anything the team must know, short' },
      },
      required: ['kind'],
    },
  };
}
