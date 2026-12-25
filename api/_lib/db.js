// Accès à la base Supabase (table "records") par l'API REST, avec la clé de service.
// Aucune dépendance : fetch natif de Node 18+.

export function makeDb({ url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY, fetchImpl = fetch } = {}) {
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY manquants');
  const base = url.replace(/\/$/, '') + '/rest/v1';
  const hdr = (extra = {}) => ({ apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', ...extra });
  const enc = encodeURIComponent;
  async function req(path, opts = {}) {
    const r = await fetchImpl(base + path, { ...opts, headers: hdr(opts.headers) });
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${await r.text()}`);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  }
  return {
    async get(kind, id) {
      const rows = await req(`/records?kind=eq.${enc(kind)}&id=eq.${enc(id)}&select=data`);
      return rows && rows[0] ? rows[0].data : null;
    },
    // filters : objet { 'data->>date': 'eq.2026-11-20' }
    async list(kind, filters = {}) {
      const out = [];
      const f = Object.entries(filters).map(([k, v]) => `&${k}=${enc(v)}`).join('');
      for (let off = 0; ; off += 1000) {
        const rows = await req(`/records?kind=eq.${enc(kind)}${f}&select=id,data&order=id&limit=1000&offset=${off}`);
        out.push(...rows.map((r) => r.data));
        if (rows.length < 1000) break;
      }
      return out;
    },
    async put(kind, id, data) {
      await req('/records?on_conflict=kind,id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([{ kind, id, data, updated_at: new Date().toISOString() }]),
      });
      return data;
    },
    async del(kind, id) {
      await req(`/records?kind=eq.${enc(kind)}&id=eq.${enc(id)}`, { method: 'DELETE' });
    },
    // Écriture conditionnelle : n'écrit que si le champ « field » de la fiche vaut encore « expected » (null = absent).
    // Sert à réserver une fiche quand plusieurs déclencheurs passent en même temps. Renvoie true si l'écriture a eu lieu.
    async swap(kind, id, field, expected, data) {
      const cond = expected == null ? `data->>${field}=is.null` : `data->>${field}=eq.${enc(expected)}`;
      const rows = await req(`/records?kind=eq.${enc(kind)}&id=eq.${enc(id)}&${cond}&select=id`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ data, updated_at: new Date().toISOString() }),
      });
      return Array.isArray(rows) && rows.length > 0;
    },
    async staffRole(userId) {
      const rows = await req(`/staff_users?user_id=eq.${enc(userId)}&select=role,name`);
      return rows && rows[0] ? rows[0] : null;
    },
    // Secrets (clé Google…) : table « secrets » lisible uniquement avec la clé de service.
    async getSecret(name) {
      try { const rows = await req(`/secrets?name=eq.${enc(name)}&select=value`); return rows && rows[0] ? rows[0].value : null; } catch { return null; }
    },
    async listSecrets(prefix) {
      const rows = await req(`/secrets?name=like.${enc(prefix + '*')}&select=name,value`);
      return rows || [];
    },
    async delSecret(name) { await req(`/secrets?name=eq.${enc(name)}`, { method: 'DELETE' }); },
    async putSecret(name, value) {
      await req('/secrets?on_conflict=name', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([{ name, value, updated_at: new Date().toISOString() }]) });
    },
  };
}

// Base en mémoire, mêmes méthodes : utilisée par les tests.
export function memDb(seed = {}) {
  const store = new Map();
  for (const [kind, items] of Object.entries(seed)) for (const [id, data] of Object.entries(items)) store.set(kind + '|' + id, structuredClone(data));
  const match = (data, filters) => Object.entries(filters).every(([k, v]) => {
    const field = k.replace(/^data->>/, '');
    const [op, val] = [v.slice(0, v.indexOf('.')), v.slice(v.indexOf('.') + 1)];
    const x = String(data[field] ?? '');
    if (data[field] == null && (op === 'gte' || op === 'lte')) return false; // comme PostgREST : une valeur absente ne se compare pas
    return op === 'eq' ? x === val : op === 'gte' ? x >= val : op === 'lte' ? x <= val : true;
  });
  return {
    store,
    async get(kind, id) { const v = store.get(kind + '|' + id); return v ? structuredClone(v) : null; },
    async list(kind, filters = {}) { return [...store.entries()].filter(([k, d]) => k.startsWith(kind + '|') && match(d, filters)).map(([, d]) => structuredClone(d)); },
    async put(kind, id, data) { store.set(kind + '|' + id, structuredClone(data)); return data; },
    async del(kind, id) { store.delete(kind + '|' + id); },
    async swap(kind, id, field, expected, data) {
      const cur = store.get(kind + '|' + id);
      if (!cur) return false;
      const v = cur[field] ?? null;
      if (expected == null ? v !== null : String(v) !== String(expected)) return false;
      store.set(kind + '|' + id, structuredClone(data));
      return true;
    },
    async staffRole() { return { role: 'owner', name: 'Test' }; },
    async getSecret(name) { return store.get('secret|' + name) ?? null; },
    async listSecrets(prefix) {
      const rows = await req(`/secrets?name=like.${enc(prefix + '*')}&select=name,value`);
      return rows || [];
    },
    async delSecret(name) { await req(`/secrets?name=eq.${enc(name)}`, { method: 'DELETE' }); },
    async putSecret(name, value) { store.set('secret|' + name, value); },
    async listSecrets(prefix) { return [...store.entries()].filter(([k]) => k.startsWith('secret|' + prefix)).map(([k, value]) => ({ name: k.slice(7), value })); },
    async delSecret(name) { store.delete('secret|' + name); },
  };
}
