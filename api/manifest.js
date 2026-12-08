// Manifeste de l'appli installée (nom et icône sur l'écran d'accueil), selon la marque du projet.
import { brand } from './_lib/brand.js';

export default function handler(req, res) {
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
