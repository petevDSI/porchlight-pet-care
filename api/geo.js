// Where is this visitor, roughly, and which sitters are near? Uses Vercel's IP location headers, or a ZIP code
// the visitor types. Nothing is stored.
const { places, rpc, miles, nearestBig, townsFor } = require('./_lib/common');

const HOME = [35.2429, -81.0373]; // Porchlight's own team (west of Charlotte)
const HOME_RADIUS = 30;
const NEAR_MILES = 40;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const h = req.headers;
  const zip = String((req.query && req.query.zip) || '').trim();
  let lat, lng, city = null, state = null;
  if (zip) {
    const p = /^\d{5}$/.test(zip) && places.zips[zip];
    if (!p) return res.status(200).json({ ok: false, reason: 'bad_zip' });
    [lat, lng, city, state] = p;
  } else if (h['x-vercel-ip-country'] === 'US' && h['x-vercel-ip-latitude'] && h['x-vercel-ip-longitude']) {
    lat = Number(h['x-vercel-ip-latitude']);
    lng = Number(h['x-vercel-ip-longitude']);
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(200).json({ ok: false, reason: 'unknown' });

  let list = [];
  try { list = await rpc('porchlight_site_directory'); } catch (e) { console.error(e.message); }
  const sitters = [];
  for (const s of Array.isArray(list) ? list : []) {
    let best = Infinity;
    for (const z of s.zips || []) { const p = places.zips[z]; if (p) best = Math.min(best, miles(lat, lng, p[0], p[1])); }
    if (best <= NEAR_MILES) sitters.push({ slug: s.slug, name: s.business_name, area: s.area || townsFor(s.zips), miles: Math.round(best) });
  }
  sitters.sort((a, b) => a.miles - b.miles);
  res.status(200).json({
    ok: true,
    // A typed ZIP shows its own town; an IP guess is only good to the nearest large city.
    near: zip ? city + ', ' + state : nearestBig(lat, lng),
    porchlight_team: miles(lat, lng, HOME[0], HOME[1]) <= HOME_RADIUS,
    sitters: sitters.slice(0, 8),
  });
};
