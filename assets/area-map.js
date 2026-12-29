(function(){
  var box = document.getElementById('area-map'); if (!box) return;
  var started = false;
  function load(){
    if (started) return; started = true;
    var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css'; document.head.appendChild(css);
    var sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js';
    sc.onload = function(){
      var AREA = [[35.340,-81.000],[35.300,-81.002],[35.260,-81.008],[35.230,-81.012],[35.200,-81.005],[35.170,-81.005],[35.150,-81.020],[35.120,-81.033],[35.100,-81.036],[35.060,-81.040],[35.020,-81.037],[35.005,-81.030],[34.995,-81.000],[34.975,-80.975],[34.975,-81.270],[35.340,-81.270]];
      var T = [['Belmont',35.2429,-81.0373],['Mt. Holly',35.2982,-81.0159],['Cramerton',35.239,-81.0751],['McAdenville',35.2601,-81.0784],['East Gastonia',35.2615,-81.136],['Lowell',35.268,-81.0994],['Ranlo',35.2863,-81.1305],['Clover',35.1112,-81.2265],['York',34.9943,-81.242],['India Hook',35.0097,-81.0368],['Newport',34.9899,-81.1009],['Lake Wylie',35.1076,-81.0423]];
      var map = L.map(box, { scrollWheelZoom: false, zoomSnap: 0.1 });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '&copy; OpenStreetMap' }).addTo(map);
      var poly = L.polygon(AREA, { color: '#14233B', weight: 3, fillColor: '#F2B33D', fillOpacity: .25 }).addTo(map);
      map.fitBounds(poly.getBounds(), { padding: [10, 10] });
      T.forEach(function(t){ L.circleMarker([t[1], t[2]], { radius: t[0] === 'Belmont' ? 9 : 6, color: '#fff', weight: 2, fillColor: t[0] === 'Belmont' ? '#14233B' : '#1f7a4d', fillOpacity: 1 }).addTo(map).bindTooltip(t[0], { permanent: false, direction: 'right', offset: [7, 0] }); });
    };
    document.head.appendChild(sc);
  }
  if ('IntersectionObserver' in window) { new IntersectionObserver(function(e, o){ if (e[0].isIntersecting) { load(); o.disconnect(); } }, { rootMargin: '300px' }).observe(box); } else load();
})();
