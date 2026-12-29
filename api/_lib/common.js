// Shared by the location and sitter-page functions. places.json holds US ZIP centers and large metro centers
// (generated from the "zipcodes" npm package).
const places = require('./places.json');
const SUPABASE_URL = 'https://vnwifihyyivxjsdvxlsv.supabase.co';
// Public (anon) key, the same one the browser already uses. Row security decides what it can read.
const fs = require('fs');
const path = require('path');
const KEY = (fs.readFileSync(path.join(process.cwd(), 'assets/app.js'), 'utf8').match(/SUPABASE_KEY = '([^']+)'/) || [])[1];

async function rpc(name, args) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args || {}),
    signal: AbortSignal.timeout(4000),
  });
  if (!r.ok) throw new Error(name + ' ' + r.status);
  return r.json();
}

function miles(aLat, aLng, bLat, bLng) {
  const rad = Math.PI / 180;
  const x = Math.sin((bLat - aLat) * rad / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin((bLng - aLng) * rad / 2) ** 2;
  return 7918 * Math.asin(Math.sqrt(x));
}

function nearestBig(lat, lng) {
  let best = null, d = Infinity;
  for (const [name, a, b] of places.big) { const m = miles(lat, lng, a, b); if (m < d) { d = m; best = name; } }
  return best;
}

// "Belmont, Mount Holly, NC" from a list of ZIP codes.
function townsFor(zips, max = 4) {
  const byState = new Map();
  let n = 0;
  for (const z of zips || []) {
    const p = places.zips[z];
    if (!p) continue;
    const towns = byState.get(p[3]) || [];
    if (!towns.includes(p[2]) && n < max) { towns.push(p[2]); n++; byState.set(p[3], towns); }
  }
  return [...byState].map(([st, towns]) => towns.join(', ') + ', ' + st).join(' and ');
}

module.exports = { places, rpc, miles, nearestBig, townsFor };
