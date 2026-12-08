// Marque de l'appli : une même base de code sert plusieurs sociétés (un projet Vercel + une base Supabase par société).
// Sans variable BRAND_*, l'appli reste « Wild Adventures ».
const D = { name: 'Wild Adventures', short: 'Wild', place: 'Al Badayer', whatsapp: '971563331185' };
const clean = (v) => String(v || '').trim();

export function brand(env = process.env) {
  const name = clean(env.BRAND_NAME) || D.name;
  const custom = name !== D.name;
  return {
    name, custom,
    short: clean(env.BRAND_SHORT) || (custom ? name : D.short),
    place: clean(env.BRAND_PLACE) || D.place,
    whatsapp: clean(env.BRAND_WHATSAPP).replace(/\D/g, '') || (custom ? '' : D.whatsapp),
    logo: clean(env.BRAND_LOGO) || (custom ? '' : '/logo.png'),
    icon: clean(env.BRAND_ICON) || (custom ? '' : '/icon-192.png'),
    icon512: clean(env.BRAND_ICON_512) || (custom ? '' : '/icon-512.png'),
    color: /^#[0-9a-f]{6}$/i.test(clean(env.BRAND_COLOR)) ? clean(env.BRAND_COLOR) : '',
  };
}

// Remplace le nom de la société dans un texte écrit pour Wild Adventures.
export function bt(s, b = brand()) {
  if (!b.custom || typeof s !== 'string') return s;
  return s.replace(/Wild Adventures/g, b.name).replace(/WILD ADVENTURES/g, b.name.toUpperCase())
    .replace(/\bWild\b/g, b.short).replace(/Al Badayer/g, b.place);
}
