// Sitemap of live sitter pages, so search engines can find them.
const { rpc } = require('./_lib/common');

module.exports = async (req, res) => {
  let list = [];
  try { list = await rpc('porchlight_site_directory'); } catch (e) { console.error(e.message); }
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600');
  res.status(200).send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    (Array.isArray(list) ? list : []).filter((s) => /^[a-z0-9-]+$/.test(s.slug)).map((s) => `  <url><loc>https://porchlightpetcare.com/${s.slug}</loc></url>\n`).join('') + '</urlset>\n');
};
