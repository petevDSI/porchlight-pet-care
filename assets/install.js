// "Add to your phone" button and step-by-step popup. Self-contained: one script tag per page.
// Any element with data-install opens it, and so does a link ending in ?install=1.
(function () {
  var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (standalone || !window.HTMLDialogElement) return; // already added, or a very old browser

  var ua = navigator.userAgent;
  var isIPad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var device = isIPad ? 'ipad' : /iPhone|iPod/.test(ua) ? 'iphone' : /Android/.test(ua) ? 'android' : 'iphone';
  var inApp = /FBAN|FBAV|Instagram|LinkedInApp|GSA\//.test(ua);
  var desktop = !isIPad && !/iPhone|iPod|Android/.test(ua);
  var sitter = !document.querySelector('link[rel=manifest]');
  var NAME = sitter ? 'this page' : 'Porchlight';
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; });

  var css = '.pl-add{display:flex;align-items:center;gap:8px;margin:20px auto;min-height:46px;padding:10px 20px;border-radius:999px;border:0;background:#F2B33D;color:#14233B;font:700 16px/1.2 Figtree,system-ui,sans-serif;cursor:pointer}'
    + '.pl-dlg{width:min(440px,calc(100vw - 24px));max-height:90vh;padding:0;border:0;border-radius:20px;color:#14233B;background:#fff;font:16px/1.45 Figtree,system-ui,sans-serif;text-align:left}'
    + '.pl-dlg::backdrop{background:rgba(20,35,59,.6)}.pl-in{padding:18px 20px 22px}'
    + '.pl-top{display:flex;justify-content:space-between;align-items:center;gap:12px}.pl-top h2{margin:0;font-size:22px}'
    + '.pl-x{border:0;background:#F4F6F9;border-radius:50%;width:40px;height:40px;font-size:22px;cursor:pointer;color:#14233B}'
    + '.pl-tabs{display:flex;gap:8px;margin:14px 0}.pl-tabs button{flex:1;min-height:42px;border-radius:999px;border:1.5px solid #C6CEDB;background:#fff;color:#14233B;font:700 15px Figtree,system-ui,sans-serif;cursor:pointer}'
    + '.pl-tabs button[aria-pressed=true]{background:#14233B;border-color:#14233B;color:#fff}'
    + '.pl-step{margin:0 0 18px}.pl-step p{margin:0 0 8px;display:flex;gap:10px}.pl-n{flex:0 0 26px;height:26px;border-radius:50%;background:#14233B;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:14px}'
    + '.pl-shot{display:block;width:100%;height:auto;border:1.5px solid #C6CEDB;border-radius:14px;background:#F4F6F9}'
    + '.pl-note{font-size:14px;color:#4A5670;margin:10px 0 0}.pl-warn{background:#FDF1D8;border-radius:12px;padding:10px 12px;margin:12px 0 0;font-size:15px}';

  // Drawn screens (not real screenshots), so they stay sharp and small.
  function T(x, y, s, o) { o = o || {}; return '<text x="' + x + '" y="' + y + '" font-family="Figtree,system-ui,sans-serif" font-size="' + (o.size || 13) + '" font-weight="' + (o.bold ? 700 : 400) + '" fill="' + (o.fill || '#14233B') + '" text-anchor="' + (o.mid ? 'middle' : 'start') + '">' + s + '</text>'; }
  function R(x, y, w, h, fill, rx, extra) { return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + (rx || 0) + '" fill="' + fill + '" ' + (extra || '') + '/>'; }
  function ring(x, y, w, h) { return R(x, y, w, h, 'none', Math.min(h / 2, 14), 'stroke="#D9480F" stroke-width="3.5"'); }
  function lamp(x, y, k) { return '<g transform="translate(' + x + ' ' + y + ') scale(' + k + ')"><path d="M6 16 19 7l13 9z" fill="#14233B"/><rect x="9" y="16" width="20" height="21" rx="3" fill="#F2B33D" stroke="#14233B" stroke-width="2.5"/></g>'; }
  function share(x, y) { return '<g transform="translate(' + x + ' ' + y + ')" fill="none" stroke="#14233B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M-6 -2h-3v13h18V-2H6"/><path d="M0 4V-11M-4.5 -6.5 0 -11l4.5 4.5"/></g>'; }
  function plus(x, y) { return R(x - 9, y - 9, 18, 18, 'none', 4, 'stroke="#14233B" stroke-width="1.8"') + '<path d="M' + (x - 4.5) + ' ' + y + 'h9M' + x + ' ' + (y - 4.5) + 'v9" stroke="#14233B" stroke-width="1.8"/>'; }
  function dots(x, y, vert) { return [-6, 0, 6].map(function (d) { return '<circle cx="' + (x + (vert ? 0 : d)) + '" cy="' + (y + (vert ? d : 0)) + '" r="2.2" fill="#14233B"/>'; }).join(''); }
  function lines(x, y) { return '<path d="M' + (x - 8) + ' ' + (y - 6) + 'h16M' + (x - 8) + ' ' + y + 'h16M' + (x - 8) + ' ' + (y + 6) + 'h11" stroke="#14233B" stroke-width="2.2" stroke-linecap="round"/>'; }
  function tabsIcon(x, y) { return '<circle cx="' + x + '" cy="' + y + '" r="17" fill="#fff"/>' + R(x - 8, y - 8, 12, 12, 'none', 2, 'stroke="#14233B" stroke-width="1.8"') + R(x - 3, y - 3, 12, 12, '#fff', 2, 'stroke="#14233B" stroke-width="1.8"'); }
  function svg(label, body) { return '<svg class="pl-shot" viewBox="0 0 320 132" role="img" aria-label="' + label + '">' + body + '</svg>'; }
  function page() { return lamp(20, 12, .8) + T(56, 36, 'Porchlight', { bold: true, size: 16 }) + R(20, 52, 200, 9, '#DDE2EA', 4) + R(20, 68, 150, 9, '#DDE2EA', 4); }
  function addr(x, w, y) { return R(x, y, w, 34, '#fff', 17, 'stroke="#C6CEDB"') + T(x + w / 2, y + 22, 'porchlightpetcare.com', { mid: true }); }
  function menu(label, rows, hit) {
    var h = '', y = 12;
    rows.forEach(function (r, i) {
      h += R(30, y, 260, 34, '#fff', 0, 'stroke="#DDE2EA"') + T(46, y + 22, r[0], { bold: i === hit }) + (r[1] ? r[1](266, y + 17) : '');
      if (i === hit) h += ring(34, y + 3, 252, 28);
      y += 36;
    });
    return svg(label, h);
  }
  function confirm(btn, title) {
    return svg('Name box with the ' + btn + ' button circled', R(30, 14, 260, 104, '#fff', 14, 'stroke="#C6CEDB"')
      + T(140, 36, title || 'Add to Home Screen', { mid: true, bold: true }) + lamp(44, 56, .9) + T(92, 80, sitter ? 'Your sitter' : 'Porchlight', { size: 15 })
      + T(252, 36, btn, { mid: true, bold: true, size: 14, fill: '#1155CC' }) + ring(230, 20, 44, 24));
  }
  function done() {
    var h = '';
    [40, 100, 220].forEach(function (x) { h += R(x, 28, 48, 48, '#C6CEDB', 12); });
    h += R(160, 28, 48, 48, '#fff', 12, 'stroke="#C6CEDB"') + lamp(167, 33, .9) + T(184, 96, sitter ? 'Your sitter' : 'Porchlight', { mid: true, size: 12 }) + ring(152, 20, 64, 84);
    return svg('Porchlight icon on a home screen', h);
  }

  var iosMenu = menu('Share menu with Add to Home Screen circled', [['Copy'], ['Add Bookmark'], ['Add to Home Screen', plus]], 2);
  var STEPS = {
    iphone: [
      ['Open this page in <b>Safari</b>. Tap the <b>three lines</b> (≡) at the left of the address bar. No three lines? Tap <b>three dots</b> (•••) instead.',
        svg('Safari bottom bar with the three lines button circled', page() + R(0, 82, 320, 50, '#E8ECF2') + '<circle cx="28" cy="107" r="17" fill="#fff"/><path d="m31 100-7 7 7 7" fill="none" stroke="#14233B" stroke-width="2.5"/>' + R(52, 90, 216, 34, '#fff', 17, 'stroke="#C6CEDB"') + lines(74, 107) + T(160, 112, 'porchlightpetcare.com', { mid: true }) + tabsIcon(292, 107) + ring(56, 90, 36, 34))],
      ['Tap <b>Share</b>.', menu('Menu with Share circled', [['Share', share], ['Add Bookmark to']], 0)],
      ['Tap <b>View More</b> if you see it, then <b>Add to Home Screen</b>.', menu('Share sheet with Add to Home Screen circled', [['View More'], ['Add to Home Screen', plus]], 1)],
      ['Leave <b>Open as Web App</b> on if you see it, then tap <b>Add</b>.', confirm('Add')],
      ['Done. Tap the <b>Porchlight</b> icon to open it.', done()]
    ],
    ipad: [
      ['Open this page in <b>Safari</b>. Tap the <b>Share</b> button at the <b>top</b> of the screen. If you don’t see it, tap <b>≡</b> or <b>•••</b> first, then <b>Share</b>.',
        svg('iPad top bar with the Share button circled', R(0, 0, 320, 52, '#E8ECF2') + addr(14, 210, 9) + share(258, 26) + ring(238, 6, 40, 40) + dots(298, 26) + '<g transform="translate(0 46)">' + page() + '</g>')],
      ['Tap <b>Add to Home Screen</b>. If it isn’t listed, tap <b>View More</b> first.', iosMenu],
      ['Tap <b>Add</b>.', confirm('Add')],
      ['Done. Tap the <b>Porchlight</b> icon to open it.', done()]
    ],
    android: [
      ['Open this page in <b>Chrome</b>. Tap the <b>three dots</b> (⋮) at the top right.',
        svg('Chrome top bar with the three dots circled', R(0, 0, 320, 52, '#E8ECF2') + addr(14, 250, 9) + dots(292, 26, true) + ring(272, 6, 40, 40) + '<g transform="translate(0 46)">' + page() + '</g>')],
      ['Tap <b>Add to Home screen</b>. Some phones say <b>Install app</b>.', menu('Chrome menu with Add to Home screen circled', [['New tab'], ['Bookmarks'], ['Add to Home screen', plus]], 2)],
      ['Tap <b>Install</b> (or <b>Add</b>).', confirm('Install', 'Install app')],
      ['Done. Look for the <b>Porchlight</b> icon on your home screen or in your app list.', done()]
    ]
  };

  var dlg, body, tabs;
  function show(d) {
    device = d;
    tabs.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.d === d); });
    var h = STEPS[d].map(function (s, i) { return '<div class="pl-step"><p><span class="pl-n">' + (i + 1) + '</span><span>' + s[0] + '</span></p>' + s[1] + '</div>'; }).join('');
    if (d === 'android' && deferred) h = '<button type="button" class="pl-add" data-now>Install now</button><p class="pl-note">Or follow the steps below.</p>' + h;
    if (sitter) h = h.replace(/<b>Porchlight<\/b> icon/g, 'new icon');
    h += '<p class="pl-note">Pictures are illustrations. Your screen may look a little different.' + (d === 'android' ? '' : ' You may need to sign in once more the first time you open the icon.') + '</p>';
    body.innerHTML = h;
    var now = body.querySelector('[data-now]');
    if (now) now.onclick = function () { deferred.prompt(); deferred = null; dlg.close(); };
  }
  function open() {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'pl-dlg';
      dlg.setAttribute('aria-labelledby', 'pl-title');
      dlg.innerHTML = '<div class="pl-in"><div class="pl-top"><h2 id="pl-title">Add ' + NAME + ' to your screen</h2><button type="button" class="pl-x" aria-label="Close">×</button></div>'
        + '<p class="pl-note">Takes under a minute. Nothing to download from an app store.</p>'
        + (inApp ? '<p class="pl-warn">You are inside another app. Open this page in ' + (device === 'android' ? 'Chrome' : 'Safari') + ' first: use the menu here and choose “Open in browser”.</p>' : '')
        + (desktop ? '<p class="pl-warn">Do these steps on your phone or tablet. Go to <b>porchlightpetcare.com</b> there.</p>' : '')
        + '<div class="pl-tabs"><button type="button" data-d="iphone">iPhone</button><button type="button" data-d="ipad">iPad</button><button type="button" data-d="android">Android</button></div><div class="pl-body"></div></div>';
      document.body.appendChild(dlg);
      body = dlg.querySelector('.pl-body');
      tabs = dlg.querySelector('.pl-tabs');
      tabs.onclick = function (e) { if (e.target.dataset.d) show(e.target.dataset.d); };
      dlg.querySelector('.pl-x').onclick = function () { dlg.close(); };
      dlg.onclick = function (e) { if (e.target === dlg) dlg.close(); };
    }
    show(device);
    dlg.showModal();
    dlg.scrollTop = 0;
  }

  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  if (!document.querySelector('[data-install]')) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'pl-add';
    b.setAttribute('data-install', '');
    b.textContent = 'Add ' + NAME + ' to your phone';
    var foot = document.querySelector('footer');
    (foot || document.body).appendChild(b);
  }
  document.addEventListener('click', function (e) { if (e.target.closest('[data-install]')) { e.preventDefault(); open(); } });
  if (/[?&]install=1\b/.test(location.search)) open();
})();
