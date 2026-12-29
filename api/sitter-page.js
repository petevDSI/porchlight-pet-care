// Serves /<sitter-slug> with that sitter's own title, description and areas already in the HTML,
// so search engines can read and list the page.
const fs = require('fs');
const path = require('path');
const { rpc, townsFor } = require('./_lib/common');

const SITE = 'https://porchlightpetcare.com';
const template = fs.readFileSync(path.join(process.cwd(), 'site.html'), 'utf8');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Search phrases, only for services the sitter actually lists.
const PHRASES = [[/walk/i, 'dog walking'], [/drop.?in/i, 'drop-in visits'], [/overnight/i, 'overnight pet sitting'], [/\bcat/i, 'cat sitting'],
  [/taxi|transport/i, 'pet taxi'], [/bird|reptile|exotic|fish/i, 'exotic pet sitting'], [/board/i, 'pet boarding'], [/house.?sit/i, 'house sitting']];

function build(d, slug) {
  const towns = townsFor(d.zips) || String(d.area || '').trim();
  const phrases = PHRASES.filter(([re]) => (d.services || []).some((s) => re.test(s.name))).map((p) => p[1]);
  const all = ['pet sitting', ...phrases];
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const first = towns ? townsFor(d.zips, 1) || towns : '';
  const title = (phrases.includes('dog walking') ? 'Dog Walking & Pet Sitting' : 'Pet Sitting') + (first ? ' in ' + first : '') + ' | ' + d.business_name;
  const list = all.length > 1 ? all.slice(0, -1).join(', ') + ' and ' + all[all.length - 1] : all[0];
  const summary = d.business_name + ' offers ' + list + (towns ? ' in ' + towns : '') + '.';
  const url = SITE + '/' + slug;
  const data = { '@context': 'https://schema.org', '@type': 'LocalBusiness', name: d.business_name, url, description: summary };
  if (towns) data.areaServed = [...(d.zips || []).map((z) => ({ '@type': 'PostalAddress', postalCode: z, addressCountry: 'US' })), towns];
  const head = [
    '<title>' + esc(title) + '</title>',
    '<meta name="description" content="' + esc(summary + ' See services, prices and open times.') + '">',
    '<link rel="canonical" href="' + esc(url) + '">',
    '<meta property="og:title" content="' + esc(title) + '">',
    '<meta property="og:description" content="' + esc(summary) + '">',
    '<script type="application/ld+json">' + JSON.stringify(data).replace(/</g, '\\u003c') + '</script>',
  ].join('\n');
  return { head, summary };
}

module.exports = async (req, res) => {
  const slug = String((req.query && req.query.slug) || '').toLowerCase();
  let html = template, cache = 'no-store';
  try {
    const d = /^[a-z0-9][a-z0-9-]{2,39}$/.test(slug) ? await rpc('porchlight_site_public', { p_slug: slug }) : null;
    if (d && d.live) {
      const { head, summary } = build(d, slug);
      html = template
        .replace(/<title>[^<]*<\/title>\n<meta name="robots" content="noindex">/, () => head)
        .replace('<p class="by">', () => '<p class="seo">' + esc(summary) + '</p><p class="by">');
      cache = 'public, s-maxage=300, stale-while-revalidate=600';
    }
  } catch (e) { console.error(e.message); } // fall back to the plain page, which still loads in the browser
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', cache);
  res.status(200).send(html);
};
module.exports.build = build;
