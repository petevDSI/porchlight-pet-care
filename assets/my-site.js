/* The sitter's dashboard for their own page. */
(function () {
  var P = window.Porchlight, sb = P.sb, h = P.h;
  var app = document.getElementById('app');
  function usd(c) { return '$' + (c / 100).toFixed(c % 100 ? 2 : 0); }
  function say(text, bad) { return h('p', { class: 'notice ' + (bad ? 'err' : 'ok'), role: bad ? 'alert' : 'status', text: text }); }
  function add(el) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]); return el; }
  function panel(title) { return add(h('section', { class: 'panel stack' }), h('h2', { text: title })); }
  function field(label, el, hint) { return h('label', { class: 'f' }, h('span', { text: label }), hint ? h('span', { class: 'hint', text: hint }) : null, el); }
  function input(value, attrs) { var el = h('input', attrs || {}); el.value = value == null ? '' : value; return el; }
  function button(text, fn, cls) { return h('button', { type: 'button', class: 'btn ' + (cls || ''), text: text, onclick: fn }); }
  function rpc(name, args) { return sb.rpc(name, args).then(function (r) { if (r.error) throw r.error; return r.data; }); }
  function fail(e) { P.toast(P.errMsg(e)); }

  function flush() { sb.functions.invoke('porchlight-sites', { body: { action: 'flush' } }).catch(function () {}); }
  function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  // GPS: runs only while this page is open with the screen on.
  var watch = null, lock = null, lastSent = 0, walkId = null, siteId = null;
  function stopWatch() {
    if (watch != null) navigator.geolocation.clearWatch(watch);
    if (lock) lock.release().catch(function () {});
    watch = null; lock = null; walkId = null;
  }
  function keepAwake() { if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (l) { lock = l; }).catch(function () {}); }
  function startWatch(id) {
    if (walkId === id) return;
    stopWatch(); walkId = id; lastSent = 0; keepAwake();
    watch = navigator.geolocation.watchPosition(function (pos) {
      if (Date.now() - lastSent < 10000) return;
      lastSent = Date.now();
      sb.rpc('porchlight_site_walk_point', { p_walk: id, p_lat: pos.coords.latitude, p_lng: pos.coords.longitude }).then(function (r) {
        if (r.error && /ended/.test(r.error.message)) { stopWatch(); load(); }
      });
    }, function () { P.toast('Location is off. Allow location for this site in your phone settings.'); }, { enableHighAccuracy: true, maximumAge: 5000 });
  }
  document.addEventListener('visibilitychange', function () { if (walkId && document.visibilityState === 'visible') keepAwake(); });
  function beginWalk(requestId) {
    if (!navigator.geolocation) return P.toast('This device cannot share its location.');
    navigator.geolocation.getCurrentPosition(function (pos) {
      rpc('porchlight_site_walk_start', { p_request: requestId }).then(function (id) {
        return sb.rpc('porchlight_site_walk_point', { p_walk: id, p_lat: pos.coords.latitude, p_lng: pos.coords.longitude }).then(function () {
          flush(); startWatch(id); load();
        });
      }).catch(fail);
    }, function () { P.toast('Allow location for this site to track a walk.'); }, { enableHighAccuracy: true, timeout: 20000 });
  }

  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function hours(d) {
    var box = add(panel('Weekly hours'), h('p', { class: 'small muted', text: 'Clients can only request times inside these hours (Eastern). Overnight stays run 6 pm to 8 am on the days you check.' }));
    var rows = DAYS.map(function (name, dow) {
      var v = d.hours.filter(function (x) { return x.dow === dow; })[0];
      var on = h('input', { type: 'checkbox' }); on.checked = !!v;
      var a = input(v ? v.start : '08:00', { type: 'time', 'aria-label': name + ' opens' }), b = input(v ? v.end : '18:00', { type: 'time', 'aria-label': name + ' closes' });
      box.appendChild(add(h('div', { class: 'row hours' }), add(h('label', { class: 'check' }), on, h('span', { text: name })), a, b));
      return { dow: dow, on: on, a: a, b: b };
    });
    return add(box, button('Save hours', function () {
      var p = rows.filter(function (r) { return r.on.checked; }).map(function (r) { return { dow: r.dow, start: r.a.value, end: r.b.value }; });
      rpc('porchlight_site_hours_save', { p: p }).then(function () { P.toast('Hours saved'); load(); }).catch(fail);
    }, 'sm'));
  }

  // ZIP boundaries come from the U.S. Census Bureau (ZIP Code Tabulation Areas, close to but not exactly USPS ZIPs).
  var CENSUS = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/1/query?';
  function census(params) {
    return fetch(CENSUS + new URLSearchParams(params)).then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
      .then(function (j) { if (j.error) throw new Error(); return j.features || []; });
  }

  function zipMap(text) {
    var el = h('div', { class: 'map' }), note = h('p', { class: 'small muted', role: 'status' });
    var start = input((text.value.match(/\d{5}/) || [''])[0], { inputmode: 'numeric', maxlength: 5, placeholder: 'Your ZIP', 'aria-label': 'ZIP code to center the map' });
    var map, shapes = {}, wait;
    function chosen() { return text.value.split(/[\s,;]+/).filter(Boolean); }
    function paint() {
      var on = chosen();
      Object.keys(shapes).forEach(function (z) {
        var yes = on.indexOf(z) >= 0;
        shapes[z].setStyle({ color: yes ? '#14233B' : '#8a93a5', weight: yes ? 2 : 1, fillColor: yes ? '#E8A33D' : '#8a93a5', fillOpacity: yes ? 0.55 : 0.08 });
      });
    }
    function toggle(z) {
      var on = chosen(), i = on.indexOf(z);
      if (i < 0) on.push(z); else on.splice(i, 1);
      text.value = on.sort().join(', '); paint();
      note.textContent = (i < 0 ? 'Added ' : 'Removed ') + z + '. ' + on.length + ' chosen. Tap Save area when done.';
    }
    function nearby() {
      if (map.getZoom() < 10) { note.textContent = 'Zoom in to see ZIP codes.'; return; }
      var b = map.getBounds();
      census({ geometry: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326,
        spatialRel: 'esriSpatialRelIntersects', outFields: 'ZCTA5', maxAllowableOffset: 0.0005, geometryPrecision: 5, f: 'geojson' }).then(function (list) {
        list.forEach(function (f) {
          var z = f.properties.ZCTA5;
          if (shapes[z]) return;
          shapes[z] = window.L.geoJSON(f).addTo(map).on('click', function () { toggle(z); })
            .bindTooltip(z, { permanent: true, direction: 'center', className: 'zip-label' });
        });
        paint();
        note.textContent = 'Tap a ZIP code to add or remove it.';
      }).catch(function () { note.textContent = 'The map of ZIP codes could not load. You can still type them in.'; });
    }
    function show(center) {
      P.leaflet().then(function () {
        el.hidden = false;
        if (!map) {
          map = window.L.map(el).setView(center, 11);
          window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors · ZIP areas: U.S. Census Bureau' }).addTo(map);
          map.on('moveend', function () { clearTimeout(wait); wait = setTimeout(nearby, 400); });
        } else map.setView(center, 11);
        map.invalidateSize(); nearby();
      }).catch(function () { note.textContent = 'The map could not load. You can still type ZIP codes in.'; });
    }
    function find() {
      var z = start.value.trim();
      if (!/^\d{5}$/.test(z)) { note.textContent = 'Enter a 5-digit ZIP code.'; return; }
      note.textContent = 'Loading the map…';
      census({ where: "ZCTA5='" + z + "'", outFields: 'INTPTLAT,INTPTLON', returnGeometry: false, f: 'json' }).then(function (list) {
        if (!list.length) { note.textContent = 'That ZIP code is not on the Census map. Try one next to it.'; return; }
        show([Number(list[0].attributes.INTPTLAT), Number(list[0].attributes.INTPTLON)]);
      }).catch(function () { note.textContent = 'The map could not load. You can still type ZIP codes in.'; });
    }
    el.hidden = true;
    text.addEventListener('input', paint);
    if (start.value) setTimeout(find, 0);
    return h('div', { class: 'stack' }, h('div', { class: 'row' }, start, button('Show map', find, 'sm ghost')), note, el);
  }

  function areas(d) {
    var box = add(panel('Service area'), h('p', { class: 'small muted', text: 'Tap ZIP codes on the map, or type them below. Clients outside them cannot send a request. Leave empty for no limit.' }));
    var z = h('textarea', { rows: 3, 'aria-label': 'ZIP codes you serve', placeholder: '28012, 28120' });
    z.value = (d.site.zips || []).join(', ');
    return add(box, zipMap(z), z, button('Save area', function () {
      rpc('porchlight_site_zips_save', { p_zips: z.value }).then(function () { P.toast('Service area saved'); load(); }).catch(fail);
    }, 'sm'));
  }

  var month = 0;
  function calendarPanel(d) {
    var box = panel('Calendar');
    function draw() {
      P.clear(box);
      var now = new Date(), first = new Date(now.getFullYear(), now.getMonth() + month, 1);
      var count = {};
      d.requests.forEach(function (r) {
        if (['accepted', 'paid', 'completed'].indexOf(r.status) < 0) return;
        var k = new Date(r.start_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
        count[k] = (count[k] || 0) + 1;
      });
      add(box, h('h2', { text: 'Calendar' }), add(h('div', { class: 'row' }), button('Earlier', function () { month--; draw(); }, 'sm ghost'),
        h('b', { text: first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) }), button('Later', function () { month++; draw(); }, 'sm ghost')),
        h('p', { class: 'small muted', text: 'Numbers are booked visits. Tap a day to mark it off, tap again to open it.' }));
      var grid = h('div', { class: 'cal' });
      DAYS.forEach(function (n) { grid.appendChild(h('span', { class: 'dow', text: n.slice(0, 3) })); });
      for (var b = 0; b < first.getDay(); b++) grid.appendChild(h('span'));
      var days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      for (var i = 1; i <= days; i++) (function (i) {
        var key = ymd(new Date(first.getFullYear(), first.getMonth(), i)), off = d.days_off.indexOf(key) >= 0;
        grid.appendChild(h('button', { type: 'button', class: off ? 'off' : '', 'aria-label': key + (off ? ', day off' : ''),
          text: i + (count[key] ? ' · ' + count[key] : '') + (off ? ' off' : ''),
          onclick: function () { rpc('porchlight_site_day_off', { p_day: key, p_off: !off }).then(load).catch(fail); } }));
      })(i);
      box.appendChild(grid);
    }
    draw();
    return box;
  }

  function signIn() {
    P.clear(app); document.getElementById('who').hidden = true;
    var email = input('', { type: 'email', autocomplete: 'email', required: true }), pass = input('', { type: 'password', autocomplete: 'current-password', minlength: 8, required: true });
    var msg = say('', true); msg.hidden = true;
    function go(signup) {
      msg.hidden = true;
      var cred = { email: email.value.trim(), password: pass.value };
      if (signup) cred.options = { emailRedirectTo: location.origin + '/my-site' };
      (signup ? sb.auth.signUp(cred) : sb.auth.signInWithPassword(cred)).then(function (r) {
        msg.hidden = false;
        if (r.error) { msg.textContent = P.errMsg(r.error); return; }
        if (!r.data.session) { msg.className = 'notice ok'; msg.textContent = 'Check your email to confirm your account, then sign in.'; return; }
        load();
      });
    }
    var form = add(panel('Your own pet sitting page, free'), h('p', { class: 'muted', text: 'Porchlight charges a small service fee per booking, and you choose who pays it. Sign in or create an account.' }),
      field('Email', email), field('Password', pass, 'At least 8 characters'), msg,
      add(h('div', { class: 'row' }), button('Sign in', function () { go(false); }), button('Create account', function () { go(true); }, 'ghost')),
      h('p', { class: 'small' }, h('a', { href: '/portal', text: 'Forgot your password? Reset it in the portal.' })));
    app.appendChild(form);
  }

  // Logos stay PNG so a see-through background stays see-through.
  function shrinkPng(file, max) {
    return new Promise(function (ok, no) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * k) || 1; c.height = Math.round(img.height * k) || 1;
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
        c.toBlob(function (blob) { if (blob) ok(blob); else no(new Error('That picture could not be read.')); }, 'image/png');
      };
      img.onerror = function () { URL.revokeObjectURL(url); no(new Error('That picture could not be read.')); };
      img.src = url;
    });
  }

  // Starting points a sitter can pick and then rewrite. [name, description, minutes, overnight]
  var TEMPLATES = [
    ['Dog walk (30 minutes)', 'A relaxed neighborhood walk with fresh water afterwards and a short note on how your dog did.', 30, false],
    ['Dog walk (60 minutes)', 'A longer walk for high-energy dogs, with play time, fresh water and a short note afterwards.', 60, false],
    ['Drop-in visit', 'A visit at your home for food, water, a potty break or litter scoop, and some company.', 30, false],
    ['Cat care visit', 'Food, fresh water, a clean litter box and quiet play or lap time, all in your cat’s own home.', 30, false],
    ['Overnight stay', 'I stay the night in your home so your pets keep their own beds and routine. Includes evening and morning care.', 720, true],
    ['Puppy visit', 'A short visit for a potty break, play and a meal if needed, to help your puppy stick to a routine.', 30, false],
    ['Senior or medication visit', 'Patient, unhurried care for older pets, including medicine given the way you and your vet have instructed.', 30, false],
    ['Small pet or exotics care', 'Feeding, fresh water and habitat checks for birds, reptiles, fish and small animals, following your care sheet.', 30, false],
    ['Pet taxi', 'A safe ride to the vet or groomer and back. Tell me where and when.', 60, false],
    ['Wedding and event pet attendant', 'I bring your pet to the photos, handle walks and breaks, and take them home when their part is done.', 240, false]
  ];

  function siteForm(d) {
    var s = d.site || {};
    var f = {
      business_name: input(s.business_name, { maxlength: 80, placeholder: 'Jane’s Pet Sitting' }), slug: input(s.slug, { maxlength: 40, placeholder: 'janes-pet-sitting' }),
      headline: input(s.headline, { maxlength: 140, placeholder: 'Loving care for your pets at home' }), area: input(s.area, { maxlength: 200, placeholder: 'Your town and the towns nearby' }),
      contact_email: input(s.contact_email, { type: 'email', maxlength: 200, placeholder: 'jane@example.com' }), color: input(s.color || '#14233B', { type: 'color' }),
      about: h('textarea', { maxlength: 3000, rows: 5, placeholder: 'Hi, I’m Jane. I’ve cared for dogs and cats for 8 years. I offer walks, drop-in visits and overnight stays, and I send a photo update after every visit.' })
    };
    f.about.value = s.about || '';
    var pub = h('input', { type: 'checkbox' }); pub.checked = !!s.published;
    var terms = h('input', { type: 'checkbox' });
    var msg = say('', true); msg.hidden = true;
    var box = add(panel(d.site ? 'Your page' : 'Create your page'),
      add(h('div', { class: 'grid' }), field('Business name', f.business_name), field('Page name', f.slug, 'porchlightpetcare.com/(your name or business)'),
        field('Headline', f.headline), field('Towns you serve', f.area), field('Email shown to clients', f.contact_email), field('Color', f.color, 'Darker colors work best')),
      field('About you', f.about),
      d.site ? add(h('label', { class: 'check' }), pub, h('span', { text: 'Publish my page' })) : add(h('label', { class: 'check' }), terms,
        h('span', { text: 'I run my own business, I am responsible for the care, insurance and taxes, and I accept Porchlight’s ' + d.fee_pct + '% service fee on each booking (I choose who pays it). Stripe processing fees come out of what I receive.' }),
        h('span', null, ' I accept the ', h('a', { href: '/legal/terms-of-service', target: '_blank', text: 'Terms of Service' }), ' and ', h('a', { href: '/legal/privacy-policy', target: '_blank', text: 'Privacy Policy' }), '.')),
      msg,
      button(d.site ? 'Save' : 'Create page', function () {
        msg.hidden = true;
        var p = {}; Object.keys(f).forEach(function (k) { p[k] = f[k].value; });
        if (d.site) p.published = pub.checked; else p.accept_terms = terms.checked;
        rpc('porchlight_site_save', { p: p }).then(function () { P.toast('Saved'); load(); }).catch(function (e) { msg.textContent = P.errMsg(e); msg.hidden = false; });
      }));
    if (d.site) {
      function upload(label, hint, fnName, size, type, done) {
        var file = h('input', { type: 'file', accept: 'image/*' });
        file.addEventListener('change', function () {
          if (!file.files[0]) return;
          (type ? shrinkPng(file.files[0], size) : P.shrinkImage(file.files[0], size, 0.82)).then(function (blob) {
            var path = s.id + '/' + P.uuid() + (type ? '.png' : '.jpg');
            return sb.storage.from('porchlight-site-photos').upload(path, blob, { contentType: type || blob.type || 'image/jpeg' }).then(function (r) {
              if (r.error) throw r.error; return rpc(fnName, { p_path: path });
            });
          }).then(function () { P.toast(done); }).catch(fail);
        });
        return field(label, file, hint);
      }
      add(box, upload('Your logo', 'Shown beside your business name', 'porchlight_site_set_logo', 500, 'image/png', 'Logo saved'),
        upload('Main photo', 'The large picture at the top of your page', 'porchlight_site_set_photo', 1600, null, 'Photo saved'),
        h('p', null, h('a', { href: '/' + s.slug, target: '_blank', rel: 'noopener', text: 'View my page' })));
    }
    return box;
  }

  function services(d) {
    var box = add(panel('Services and prices'), h('p', { class: 'small muted', text: 'Enter your price. Choose who pays the ' + d.fee_pct + '% service fee under Service fee.' }));
    function row(v) {
      var name = input(v && v.name, { maxlength: 80, 'aria-label': 'Service name' }), desc = h('textarea', { maxlength: 300, rows: 3, 'aria-label': 'Short description' });
      var price = input(v ? v.price_cents / 100 : '', { type: 'number', min: 5, max: 2000, step: '0.01', 'aria-label': 'Your price in dollars' });
      var mins = input(v ? v.duration_minutes : 30, { type: 'number', min: 15, max: 720, step: 15, 'aria-label': 'Length in minutes' });
      var night = h('input', { type: 'checkbox' }); night.checked = !!(v && v.overnight);
      desc.value = (v && v.description) || '';
      function save(remove) {
        rpc('porchlight_site_service_save', { p: { id: v ? v.id : null, name: name.value, description: desc.value, price_cents: Math.round(Number(price.value) * 100), duration_minutes: Number(mins.value), overnight: night.checked, remove: !!remove } })
          .then(load).catch(fail);
      }
      var pick = null;
      if (!v) {
        pick = h('select', { 'aria-label': 'Choose a service' }, [h('option', { value: '', text: 'Choose a service…' })].concat(TEMPLATES.map(function (t, i) {
          return h('option', { value: String(i), text: t[0] });
        }), [h('option', { value: 'own', text: 'Something else (write your own)' })]));
        pick.addEventListener('change', function () {
          var t = TEMPLATES[pick.value] || ['', '', 30, false];
          name.value = t[0]; desc.value = t[1]; mins.value = t[2]; night.checked = t[3];
        });
      }
      return add(h('div', { class: 'item' }), add(h('div', { class: 'grid', style: 'flex:1 1 100%' }),
        pick ? add(h('div', { class: 'wide' }), field('Add a service', pick, 'Pick one, then change any of the words to suit you')) : null, field('Service', name), field('Description', desc), field('Your price ($)', price), field('Minutes', mins), add(h('label', { class: 'check' }), night, h('span', { text: 'Overnight stay' }))),
        add(h('div', { class: 'acts' }), button(v ? 'Save' : 'Add service', function () { save(false); }, 'sm'), v ? button('Remove', function () { save(true); }, 'sm ghost') : null));
    }
    d.services.forEach(function (v) { box.appendChild(row(v)); });
    box.appendChild(row(null));
    return box;
  }

  function feeChoice(d) {
    var pct = d.fee_pct, fee = Math.round(3000 * pct / 100);
    var opts = [['client', 'Client pays it', fee], ['split', 'Split 50/50', Math.round(fee / 2)], ['sitter', 'I pay it', 0]];
    var pick = h('select', { 'aria-label': 'Who pays the service fee' }, opts.map(function (o) {
      return h('option', { value: o[0], text: o[1] });
    }));
    var example = h('p', { role: 'status' });
    function show() {
      var share = opts.filter(function (o) { return o[0] === pick.value; })[0][2];
      example.textContent = 'On a $30 visit the client pays ' + usd(3000 + share) + ' and you get ' + usd(3000 + share - fee) + '.';
    }
    pick.addEventListener('change', show);
    pick.value = d.site.fee_payer || 'client';
    show();
    return add(panel('Service fee'), h('p', { class: 'small muted', text: 'Porchlight’s fee is ' + pct + '% of your price. Amounts below are before Stripe’s processing fee. A change applies to new requests only.' }), pick, example,
      button('Save', function () { rpc('porchlight_site_fee_payer_save', { p_payer: pick.value }).then(function () { P.toast('Saved'); load(); }).catch(fail); }, 'sm'));
  }

  function payments(d) {
    var box = panel('Getting paid');
    function call(action) {
      return sb.functions.invoke('porchlight-sites', { body: { action: action } }).then(function (r) {
        if (r.error || !r.data) throw new Error('Card payments are not open yet.');
        return r.data;
      });
    }
    if (d.site.charges_enabled) return add(box, say('Your Stripe account is ready. To offer Cash App Pay, check that it is turned on in your Stripe payment methods.'));
    add(box, h('p', { text: 'Connect your own Stripe account so client payments go to you. Clients cannot send requests until this is done.' }),
      add(h('div', { class: 'row' }), button(d.site.has_stripe ? 'Finish Stripe setup' : 'Connect Stripe', function () { call('onboard').then(function (x) { location.href = x.url; }).catch(fail); }),
        d.site.has_stripe ? button('Check status', function () { call('refresh').then(load).catch(fail); }, 'ghost') : null));
    return box;
  }

  function badges(d_site) {
    var box = panel('Badges'), body = h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Loading…' }));
    add(box, h('p', { class: 'small muted', text: 'Badges show on your page after Porchlight has reviewed them. Files are private: only you and Porchlight can see them.' }), body);
    var user = d_site.id;
    rpc('porchlight_site_badges_mine').then(function (m) {
      P.clear(body);
      [['insurance', 'Insured', 'Certificate of pet-sitter liability insurance'], ['bond', 'Bonded', 'Bond certificate']].forEach(function (k) {
        var last = m.documents.filter(function (x) { return x.kind === k[0]; })[0];
        var state = m.badges[k[0]] ? 'Badge is on, good through ' + m.badges[k[0]] + '.' : '';
        if (last && last.status === 'pending') state += ' Waiting for review.';
        if (last && last.status === 'rejected') state += ' Not accepted' + (last.note ? ': ' + last.note : '.');
        var file = h('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png' });
        file.addEventListener('change', function () {
          var f = file.files[0];
          if (!f) return;
          var ext = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' }[f.type];
          if (!ext || f.size > 10485760) return P.toast('Use a PDF, JPG or PNG under 10 MB.');
          var path = user + '/' + P.uuid() + ext;
          sb.storage.from('porchlight-site-docs').upload(path, f, { contentType: f.type }).then(function (r) {
            if (r.error) throw r.error; return rpc('porchlight_site_doc_submit', { p_kind: k[0], p_path: path });
          }).then(function () { P.toast('Sent for review'); load(); }).catch(fail);
        });
        add(body, field(k[1] + ' badge: upload your ' + k[2].toLowerCase(), file, state.trim() || 'PDF or photo, under 10 MB'));
      });
      add(body, h('h3', { text: 'Background check badge' }));
      if (m.badges.background) return add(body, say('Badge is on. Checked ' + m.badges.background + ', good for 12 months.'));
      if (m.check_status === 'requested') return add(body, say('Request received. We will email you the fee and next steps.'));
      var ok = h('input', { type: 'checkbox' });
      add(body, h('p', { class: 'small', text: 'Porchlight runs the check for a fee. We email you the price before anything is run or charged.' }),
        h('p', { class: 'small' }, h('a', { href: '/legal/background-check-disclosure', target: '_blank', rel: 'noopener', text: 'Read the Background Check Disclosure' })),
        add(h('label', { class: 'check' }), ok, h('span', { text: 'I have read the disclosure and authorize Porchlight and its consumer reporting agency to obtain a background report about me.' })),
        button('Request background check', function () { rpc('porchlight_site_check_request', { p_authorize: ok.checked }).then(function () { load(); }).catch(fail); }, 'sm'));
    }).catch(function () { P.clear(body); add(body, h('p', { class: 'muted', text: 'Badges are not open yet.' })); });
    return box;
  }

  var openClient = null;
  // A note and photos for one visit. "Send" emails the client their private link the first time.
  function reportBox(v) {
    var box = h('div', { class: 'stack' }), BUCKET = 'porchlight-site-visits';
    if (Date.now() < new Date(v.start_at) - 2 * 3600e3) return add(box, h('p', { class: 'small muted', text: 'You can add a visit report from 2 hours before the visit.' }));
    var open = button('Visit report and photos', function () {
      open.disabled = true;
      rpc('porchlight_site_report_get', { p_request: v.id }).then(draw).catch(function (e) { open.disabled = false; fail(e); });
    }, 'sm');
    function draw(r) {
      var paths = (r.photo_paths || []).slice(), sent = r.sent_at, urls = {};
      var note = h('textarea', { rows: 4, maxlength: 3000, 'aria-label': 'Note for your client', placeholder: 'How did it go? Meals, walk, meds, mood…' });
      note.value = r.note || '';
      var grid = h('div', { class: 'photos' }), state = h('p', { class: 'small muted' });
      var file = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
      var add1 = button('Add photos', function () { file.click(); }, 'sm ghost');
      var send = button('Send to client', function () { save(true); }, 'sm');
      var keep = button('Save', function () { save(false); }, 'sm ghost');
      function label() {
        state.textContent = sent ? 'Sent ' + P.fmtDay(sent) + '. Saved changes show on your client’s visit page.' : 'Your client sees nothing until you send it.';
        send.hidden = !!sent;
      }
      function show() {
        P.clear(grid);
        paths.forEach(function (p) {
          if (!urls[p]) return;
          grid.appendChild(add(h('div'), h('img', { src: urls[p], alt: 'Visit photo' }), button('Remove', function () {
            paths = paths.filter(function (q) { return q !== p; }); show(); save(false).then(function (ok) { if (ok) sb.storage.from(BUCKET).remove([p]); });
          }, 'sm ghost')));
        });
      }
      function save(sending) {
        send.disabled = keep.disabled = true;
        return rpc('porchlight_site_report_save', { p: { request_id: v.id, note: note.value, photo_paths: paths, send: sending } }).then(function (x) {
          sent = x.sent_at; label(); send.disabled = keep.disabled = false;
          if (sending) { flush(); P.toast('Report sent to your client'); } else P.toast('Saved');
          return true;
        }).catch(function (e) { send.disabled = keep.disabled = false; fail(e); return false; });
      }
      file.addEventListener('change', function () {
        var files = Array.prototype.slice.call(file.files || []).slice(0, 12 - paths.length);
        if (!files.length) return P.toast('A report can hold up to 12 photos.');
        add1.disabled = true; add1.textContent = 'Uploading ' + files.length + '…';
        Promise.all(files.map(function (f) {
          var path = siteId + '/' + v.id + '/' + P.uid() + '.jpg';
          return P.shrinkImage(f).then(function (blob) {
            return sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || 'image/jpeg' }).then(function (x) {
              if (x.error) throw x.error;
              urls[path] = URL.createObjectURL(blob); paths.push(path);
            });
          });
        })).catch(fail).then(function () {
          add1.disabled = false; add1.textContent = 'Add photos'; file.value = ''; show(); return save(false);
        });
      });
      P.signedUrls(paths, BUCKET).then(function (m) { Object.assign(urls, m); show(); });
      label(); P.clear(box);
      add(box, h('h3', { text: 'Visit report' }), note, grid, add(h('div', { class: 'row' }), add1, keep, send, file), state);
    }
    return add(box, open);
  }

  function schedulePanel() {
    var box = panel('Today and coming up'), body = h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Loading…' }));
    add(box, body);
    var CODE = { door_code: 'Door', lockbox_code: 'Lockbox', alarm_code: 'Alarm', wifi: 'Wi-Fi' };
    function line(label, text) { return text ? add(h('p'), h('strong', { text: label + ': ' }), h('span', { text: text })) : null; }
    function card(v) {
      var codes = h('div');
      if (v.has_codes && v.codes_open) codes.appendChild(button('Show entry codes', function () {
        rpc('porchlight_site_codes', { p_request: v.id }).then(function (k) {
          P.clear(codes); Object.keys(CODE).forEach(function (n) { if (k[n]) codes.appendChild(line(CODE[n], k[n])); });
        }).catch(fail);
      }, 'sm'));
      else codes.appendChild(h('p', { class: 'small muted', text: !v.has_codes ? 'No entry codes saved by this client.'
        : v.status === 'accepted' ? 'Entry codes unlock once this visit is paid.' : 'Entry codes unlock ' + P.fmtDay(v.codes_from) + ' at ' + P.fmtTime(v.codes_from) + '.' }));
      var when = P.fmtDay(v.start_at) + ', ' + P.fmtTime(v.start_at);
      var el = add(h('details', { class: 'item' }),
        h('summary', { text: when + ' · ' + v.client_name + ' · ' + v.service_name + (v.pets.length ? ' · ' + v.pets.map(function (p) { return p.name; }).join(', ') : '') }),
        add(h('p'), h('a', { href: 'https://maps.google.com/?q=' + encodeURIComponent(v.address || ''), target: '_blank', rel: 'noopener', text: v.address || 'No address' })),
        v.phone ? add(h('p'), h('a', { href: 'tel:' + String(v.phone).replace(/[^0-9+]/g, ''), text: v.phone })) : null,
        reportBox(v), codes, line('House instructions', v.house_notes), line('This visit', v.request_notes), line('Your private notes', v.private_notes));
      v.pets.forEach(function (p) {
        add(el, h('h3', { text: p.name + (p.species ? ' (' + p.species + ')' : '') }), line('Feeding', p.feeding), line('Medications', p.medications), line('Vet', p.vet), line('Notes', p.notes));
      });
      return el;
    }
    rpc('porchlight_site_schedule').then(function (list) {
      P.clear(body);
      if (!list.length) return body.appendChild(h('p', { class: 'muted', text: 'No booked visits in the next two weeks.' }));
      var today = new Date().toDateString();
      list.forEach(function (v) { var el = card(v); el.open = new Date(v.start_at).toDateString() === today; body.appendChild(el); });
    }).catch(function () { P.clear(body); add(body, h('p', { class: 'muted', text: 'The schedule is not open yet.' })); });
    return box;
  }

  function clientsPanel(d) {
    var box = panel('Clients and pets'), body = h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'Loading…' }));
    add(box, h('p', { class: 'small muted', text: 'Everyone who books you is added here. Other sitters cannot see your list. Clients update their own pets and home details at porchlightpetcare.com/my-pets.' }), body);
    function form(fields, values) {
      var inputs = {}, grid = h('div', { class: 'grid' });
      fields.forEach(function (f) {
        var el = f[2] ? h('textarea', { rows: 2, maxlength: 1000 }) : input('', { maxlength: 300 });
        el.value = (values && values[f[0]]) || ''; inputs[f[0]] = el; grid.appendChild(field(f[1], el));
      });
      return { el: grid, value: function () { var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; }); return o; } };
    }
    var CLIENT = [['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['address', 'Address'], ['notes', 'Your private notes (clients cannot see these; no codes here)', true]];
    var PET = [['name', 'Pet name'], ['species', 'Kind of animal'], ['breed', 'Breed'], ['age', 'Age'], ['feeding', 'Feeding', true], ['medications', 'Medications', true], ['vet', 'Vet', true], ['notes', 'Behavior and other notes', true]];
    function clientForm(c) {
      var f = form(CLIENT, c);
      return add(h('div', { class: 'stack' }), f.el, add(h('div', { class: 'row' }), button(c ? 'Save client' : 'Add client', function () {
        var p = f.value(); p.id = c ? c.id : null;
        rpc('porchlight_site_client_save', { p: p }).then(function (id) { openClient = id; P.toast('Saved'); draw(); }).catch(fail);
      }, 'sm'), c ? button('Delete client', function () {
        if (window.confirm('Delete ' + c.name + ' and their pets? Booked visits are not cancelled.')) rpc('porchlight_site_client_delete', { p_id: c.id }).then(function () { openClient = null; draw(); }).catch(fail);
      }, 'sm ghost') : null));
    }
    function petForm(c, pet) {
      var f = form(PET, pet);
      function save(remove) { var p = f.value(); p.id = pet ? pet.id : null; p.client_id = c.id; p.remove = !!remove; rpc('porchlight_site_pet_save', { p: p }).then(function () { openClient = c.id; P.toast('Saved'); draw(); }).catch(fail); }
      return add(h('details'), h('summary', { text: pet ? pet.name + (pet.species ? ' (' + pet.species + ')' : '') : 'Add a pet' }), f.el,
        add(h('div', { class: 'row' }), button(pet ? 'Save pet' : 'Add pet', function () { save(false); }, 'sm'), pet ? button('Remove', function () { if (window.confirm('Remove ' + pet.name + '?')) save(true); }, 'sm ghost') : null));
    }
    function repeatForm(c) {
      var service = h('select', { 'aria-label': 'Service' }, d.services.map(function (s) { return h('option', { value: s.id, text: s.name }); }));
      var from = input('', { type: 'date' }), until = input('', { type: 'date' }), time = input('12:00', { type: 'time' });
      var every = h('select', { 'aria-label': 'How often' }, h('option', { value: '1', text: 'Every week' }), h('option', { value: '2', text: 'Every 2 weeks' }));
      var boxes = DAYS.map(function () { return h('input', { type: 'checkbox' }); });
      return add(h('details'), h('summary', { text: 'Schedule repeating visits' }),
        h('p', { class: 'small muted', text: 'Your client gets an email and saves a card to book them. Each visit is charged about 3 days ahead. Up to 90 days out.' }),
        add(h('div', { class: 'grid' }), field('Service', service), field('How often', every), field('First date', from), field('Last date', until), field('Time (Eastern)', time)),
        add(h('div', { class: 'row' }), DAYS.map(function (n, i) { return add(h('label', { class: 'check' }), boxes[i], h('span', { text: n.slice(0, 3) })); }).reduce(function (row, el) { row.appendChild(el); return row; }, h('div', { class: 'row' }))),
        button('Send to client', function () {
          var days = boxes.map(function (b, i) { return b.checked ? i : -1; }).filter(function (i) { return i >= 0; });
          rpc('porchlight_site_series_create', { p: { client_id: c.id, service_id: service.value, from: from.value || null, until: until.value || null, time: time.value || null, every: Number(every.value), days: days } })
            .then(function (n) { openClient = c.id; P.toast(n + ' visits sent to ' + c.name); flush(); draw(); }).catch(fail);
        }, 'sm'));
    }
    function draw() {
      rpc('porchlight_site_crm').then(function (list) {
        P.clear(body);
        var find = input('', { type: 'search', placeholder: 'Search by client or pet name', 'aria-label': 'Search clients' }), rows = [];
        if (list.length) body.appendChild(find);
        list.forEach(function (c) {
          var el = add(h('details', { class: 'item' }), h('summary', { text: c.name + (c.pets.length ? ' · ' + c.pets.map(function (p) { return p.name; }).join(', ') : '') }),
            clientForm(c), h('h3', { text: 'Pets' }), add.apply(null, [h('div', { class: 'stack' })].concat(c.pets.map(function (p) { return petForm(c, p); }), [petForm(c, null)])),
            d.services.length ? repeatForm(c) : null, h('h3', { text: 'Visits' }),
            c.visits.length ? add.apply(null, [h('ul')].concat(c.visits.map(function (v) {
              return h('li', { text: P.fmtDay(v.start_at) + ', ' + P.fmtTime(v.start_at) + ' · ' + v.service_name + ' · ' + (v.status === 'pending' ? 'waiting for their card' : v.status) + (v.pet_notes ? ' · “' + v.pet_notes + '”' : '') });
            }))) : h('p', { class: 'muted', text: 'No visits yet.' }));
          el.open = openClient === c.id;
          rows.push({ el: el, text: (c.name + ' ' + c.pets.map(function (p) { return p.name; }).join(' ')).toLowerCase() });
          body.appendChild(el);
        });
        find.addEventListener('input', function () { rows.forEach(function (r) { r.el.hidden = r.text.indexOf(find.value.trim().toLowerCase()) < 0; }); });
        body.appendChild(add(h('details'), h('summary', { text: 'Add a client' }), clientForm(null)));
      }).catch(function () { P.clear(body); add(body, h('p', { class: 'muted', text: 'Client records are not open yet.' })); });
    }
    draw();
    return box;
  }

  function requests(d) {
    var box = panel('Requests');
    if (!d.requests.length) return add(box, h('p', { class: 'muted', text: 'No requests yet.' }));
    d.requests.forEach(function (r) {
      function money(body, ok) { return function (e) {
        var b = e.target; b.disabled = true;
        sb.functions.invoke('porchlight-sites', { body: body }).then(function (x) {
          if (x.data && !x.error) { P.toast(ok(x.data)); return load(); }
          var res = x.error && x.error.context;
          (res && res.json ? res.json() : Promise.resolve({})).catch(function () { return {}; }).then(function (j) { P.toast(j.error || 'Card payments are not open yet.'); load(); });
        });
      }; }
      var charged = function (x) { return x.accepted != null ? x.accepted + ' visits booked. Each is charged about 3 days ahead.' : x.paid ? 'Accepted and charged.' : x.later ? 'Accepted. It is charged about 3 days ahead.' : 'Accepted, but the payment failed. Your client was asked to update it.'; };
      // A waiting series is answered once, from its earliest visit.
      var series = r.series_id ? d.requests.filter(function (q) { return q.series_id === r.series_id && q.status === r.status; }).sort(function (a, b) { return a.start_at < b.start_at ? -1 : 1; }) : [];
      if (r.status === 'requested' && series.length && series[0].id !== r.id) return;
      var waiting = !!(r.charge_after && new Date(r.charge_after) > new Date());
      function cancelVisit(text) { var go = money({ action: 'cancel', request: r.id }, function () { return 'Visit cancelled.'; }); return function (e) { if (window.confirm(text)) go(e); }; }
      function set(status) { return function () { rpc('porchlight_site_set_status', { p_request: r.id, p_status: status }).then(function () { flush(); load(); }).catch(fail); }; }
      var acts = h('div', { class: 'acts' });
      if (r.status === 'requested' && r.series_id) add(acts, button('Accept all ' + series.length + ' visits', money({ action: 'accept', request: r.id }, charged), 'sm'),
        button('Decline all', function () { rpc('porchlight_site_series_answer', { p_series: r.series_id, p_accept: false }).then(function () { flush(); load(); }).catch(fail); }, 'sm ghost'),
        h('span', { class: 'small', text: 'Repeats through ' + P.fmtDay(series[series.length - 1].start_at) + '. Each visit is charged about 3 days ahead.' }));
      else if (r.status === 'requested') add(acts, button('Accept and charge ' + usd(r.total_cents), money({ action: 'accept', request: r.id }, charged), 'sm'), button('Decline', set('declined'), 'sm ghost'));
      if (r.status === 'accepted' && waiting && !r.charge_error) add(acts, h('span', { class: 'small', text: 'Booked. Charges ' + P.fmtDay(r.charge_after) + '.' }), button('Cancel', cancelVisit('Cancel this visit? The client has not been charged.'), 'sm ghost'));
      else if (r.status === 'accepted') add(acts, button('Retry charge', money({ action: 'accept', request: r.id }, charged), 'sm'), button('Cancel', cancelVisit('Cancel this visit? The client has not been charged.'), 'sm ghost'));
      if (r.status === 'paid') add(acts, button('Mark completed', set('completed'), 'sm'), button('Cancel', cancelVisit('Cancel this visit? The client gets a full refund of ' + usd(r.total_cents) + '. Stripe does not return its processing fee to you.'), 'sm ghost'));
      if (r.status === 'accepted' && r.charge_error) add(acts, h('span', { class: 'small', text: 'Payment failed. Not confirmed yet.' }));
      if (r.series_id && (r.status === 'accepted' || r.status === 'paid') && new Date(r.start_at) > new Date()) {
        var stop = money({ action: 'cancel', request: r.id, all: true }, function (x) { return x.cancelled + ' visits cancelled.'; });
        add(acts, button('End series', function (e) { if (window.confirm('Cancel every upcoming visit in this series? Paid ones are refunded in full.')) stop(e); }, 'sm ghost'));
      }
      var open = d.open_walk && d.open_walk.request_id === r.id;
      var near = Math.abs(new Date(r.start_at) - Date.now()) < 24 * 3600e3;
      if (open) add(acts, button('End walk', function () { rpc('porchlight_site_walk_end', { p_walk: d.open_walk.id }).then(function () { stopWatch(); load(); }).catch(fail); }, 'sm'));
      else if (near && (r.status === 'accepted' || r.status === 'paid')) add(acts, button('Start GPS walk', function () { beginWalk(r.id); }, 'sm ghost'));
      if (open) add(acts, h('span', { class: 'small', text: 'Sharing location. Keep this page open and the screen on.' }));
      box.appendChild(add(h('div', { class: 'item' }), add(h('div', { class: 'main' },
        h('b', { text: r.service_name + ' · ' + P.fmtDay(r.start_at) + ', ' + P.fmtTime(r.start_at) }),
        h('span', { text: r.client_name + ' · ' + r.client_phone + ' · ' + r.client_email }),
        h('span', { class: 'muted', text: r.address }), r.pet_notes ? h('span', { class: 'muted', text: r.pet_notes }) : null,
        h('span', { class: 'small', text: 'Your price ' + usd(r.price_cents) + ' · client pays ' + usd(r.total_cents) + ' · you get ' + usd(r.total_cents - r.fee_cents) + ' before Stripe fees' })),
        h('span', { class: 'chip ' + r.status, text: r.status })), acts));
    });
    return box;
  }

  function load() {
    sb.auth.getSession().then(function (res) {
      var session = res.data && res.data.session;
      if (!session) return signIn();
      document.getElementById('who').hidden = false; document.getElementById('who-email').textContent = session.user.email;
      rpc('porchlight_site_mine').then(function (d) {
        P.clear(app);
        if (!d.site && !d.can_create) return app.appendChild(add(panel('Coming soon'), h('p', { text: 'New sitter pages are not open yet. Email hello@porchlightpetcare.com to be told when they are.' })));
        if (!d.site) return app.appendChild(siteForm(d));
        siteId = d.site.id;
        add(app, schedulePanel(), requests(d), clientsPanel(d), calendarPanel(d), areas(d), hours(d), siteForm(d), services(d), feeChoice(d), payments(d), badges(d.site));
        if (d.open_walk) startWatch(d.open_walk.id);
      }).catch(function (e) { P.clear(app).appendChild(say(P.errMsg(e), true)); });
    });
  }
  document.getElementById('signout').addEventListener('click', function () { stopWatch(); sb.auth.signOut().then(signIn); });
  if (/stripe=back/.test(location.search)) sb.functions.invoke('porchlight-sites', { body: { action: 'refresh' } }).then(load); else load();
})();
