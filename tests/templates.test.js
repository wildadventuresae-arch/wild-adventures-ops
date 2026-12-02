import { test } from 'node:test';
import assert from 'node:assert/strict';
import { templateDefs, createTemplates } from '../api/_lib/templates.js';

test('modèles : 6 définitions valides (variables numérotées, jamais en fin de texte, exemples complets)', () => {
  const defs = templateDefs(['en', 'fr']);
  assert.equal(defs.length, 6);
  for (const d of defs) {
    const body = d.components[0];
    const vars = [...body.text.matchAll(/\{\{(\d+)\}\}/g)].map((m) => +m[1]);
    const n = Math.max(...vars);
    assert.deepEqual([...new Set(vars)].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i + 1));
    assert.equal(body.example.body_text[0].length, n, d.name);
    assert.doesNotMatch(body.text.trim(), /\}\}$/, d.name + ' finit par une variable');
    assert.doesNotMatch(body.text.trim(), /^\{\{/, d.name + ' commence par une variable');
    assert.equal(d.category, 'UTILITY');
  }
});

test('création : saute les modèles existants, crée les autres', async () => {
  process.env.WA_TOKEN = 't'; process.env.WA_WABA_ID = '727';
  const posts = [];
  const fetchImpl = async (url, o = {}) => {
    if (o.method === 'POST') { posts.push(JSON.parse(o.body)); return { ok: true, json: async () => ({ id: 'x', status: 'PENDING' }) }; }
    return { ok: true, json: async () => ({ data: [{ name: 'wa_feedback_request', language: 'en', status: 'APPROVED' }] }) };
  };
  const r = await createTemplates(fetchImpl);
  assert.equal(posts.length, 5);
  assert.equal(r.find((x) => x.name === 'wa_feedback_request' && x.language === 'en').status, 'déjà créé');
  delete process.env.WA_WABA_ID; delete process.env.WA_TOKEN;
});
