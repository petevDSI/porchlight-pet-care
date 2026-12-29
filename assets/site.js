/* A sitter's public page: /<name>, and the private payment view /<name>?pay=<token>. */
(function () {
  var P = window.Porchlight, sb = P.sb, h = P.h;
  var app = document.getElementById('app');
  var q = new URLSearchParams(location.search);
  var slug = location.pathname.replace(/^\/+|\/+$/g, '').replace(/^site(\.html)?$/, '') || q.get('s') || '';
  function usd(c) { return '$' + (c / 100).toFixed(c % 100 ? 2 : 0); }
  function panel() { var el = h('section', { class: 'panel stack' }); for (var i = 0; i < arguments.length; i++) if (arguments[i]) el.appendChild(typeof arguments[i] === 'string' ? document.createTextNode(arguments[i]) : arguments[i]); return el; }
  function say(text, bad) { return h('p', { class: 'notice ' + (bad ? 'err' : 'ok'), role: bad ? 'alert' : 'status', text: text }); }
  function when(iso) { return P.fmtDayLong(iso) + ' at ' + P.fmtTime(iso) + ' Eastern'; }
  function title(name) { document.title = name; document.getElementById('biz').textContent = name; }
  function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }

  // Made-up openings, shown only to the sitter before they have added a service.
  function sampleDays(from) {
    var days = [], tomorrow = addDays(new Date(), 1);
    for (var i = 0; i < 42; i++) { var d = addDays(from, i); if (ymd(d) >= ymd(tomorrow)) days.push(ymd(d)); }
    return Promise.resolve({ data: days });
  }
  function sampleSlots(key) { return Promise.resolve({ data: ['14', '17', '21'].map(function (hr) { return key + 'T' + hr + ':00:00Z'; }) }); }

  // Six weeks of days; only days with an opening can be picked, then a time.
  function calendar(slug, pick, sample) {
    var chosen = null, page = 0, day = null, turn = 0;
    var head = h('div', { class: 'row' }), grid = h('div', { class: 'cal' }), times = h('div', { class: 'row times' });
    var box = h('div', { class: 'stack' }, h('span', { text: 'Date and time (Eastern)' }), head, grid, times);
    function start() { var t = new Date(); return addDays(t, page * 42); }
    function draw() {
      var from = start(), mine = ++turn;
      chosen = null; day = null; P.clear(times); P.clear(grid); P.clear(head);
      var back = h('button', { type: 'button', class: 'btn sm ghost', text: 'Earlier', onclick: function () { page--; draw(); } });
      var more = h('button', { type: 'button', class: 'btn sm ghost', text: 'Later', onclick: function () { page++; draw(); } });
      back.disabled = page === 0; more.disabled = page >= 2;
      head.appendChild(back); head.appendChild(more);
      (sample ? sampleDays(from) : sb.rpc('porchlight_site_open_days', { p_slug: slug, p_service: pick.value, p_from: ymd(from) })).then(function (r) {
        if (mine !== turn) return;
        var open = (r.data || []).map(function (x) { return typeof x === 'string' ? x : x.porchlight_site_open_days; });
        ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach(function (n) { grid.appendChild(h('span', { class: 'dow', text: n })); });
        for (var b = 0; b < from.getDay(); b++) grid.appendChild(h('span'));
        for (var i = 0; i < 42; i++) (function (d) {
          var key = ymd(d);
          var label = d.getDate() === 1 || ymd(d) === ymd(from) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : String(d.getDate());
          var btn = h('button', { type: 'button', text: label, 'aria-label': d.toDateString() });
          btn.disabled = open.indexOf(key) < 0;
          btn.addEventListener('click', function () { showTimes(key, btn); });
          grid.appendChild(btn);
        })(addDays(from, i));
        if (!open.length) times.appendChild(h('span', { class: 'muted', text: 'No openings in these weeks.' }));
      });
    }
    function showTimes(key, btn) {
      day = key; chosen = null;
      grid.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === btn); });
      (sample ? sampleSlots(key) : sb.rpc('porchlight_site_slots', { p_slug: slug, p_service: pick.value, p_day: key })).then(function (r) {
        if (day !== key) return;
        P.clear(times);
        (r.data || []).forEach(function (x) {
          var iso = typeof x === 'string' ? x : x.porchlight_site_slots;
          var t = h('button', { type: 'button', class: 'btn sm ghost', text: P.fmtTime(iso) });
          t.addEventListener('click', function () {
            chosen = iso;
            times.querySelectorAll('button').forEach(function (b) { b.classList.toggle('ghost', b !== t); });
          });
          times.appendChild(t);
        });
      });
    }
    pick.addEventListener('change', function () { page = 0; draw(); });
    draw();
    return { el: box, value: function () { return chosen; }, reload: draw };
  }

  // The client's map of the sitter's walk, refreshed while it is going.
  function track(token, after) {
    var box = panel(h('h2', { text: 'Walk tracking' })), note = h('p', { class: 'muted' }), el = h('div', { class: 'map' }), map, line, dot;
    box.hidden = true; box.appendChild(note); box.appendChild(el); after.appendChild(box);
    function tick() {
      sb.rpc('porchlight_site_walk_view', { p_token: token }).then(function (r) {
        var w = r.data;
        if (!w) return setTimeout(tick, 30000);
        box.hidden = false;
        note.textContent = (w.live ? 'Started at ' : 'Finished. Started at ') + P.fmtTime(w.started_at) + (w.points.length ? '' : '. Waiting for the first location.');
        if (w.live) setTimeout(tick, 15000); else setTimeout(tick, 60000);
        if (!w.points.length) return;
        P.leaflet().then(function () {
          var last = w.points[w.points.length - 1];
          if (!map) {
            map = window.L.map(el).setView(last, 16);
            window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
            line = window.L.polyline(w.points).addTo(map); dot = window.L.circleMarker(last, { radius: 8 }).addTo(map);
          } else { line.setLatLngs(w.points); dot.setLatLng(last); map.panTo(last); }
          map.invalidateSize();
        }).catch(function () { note.textContent = 'The map could not load.'; });
      });
    }
    tick();
  }

  // Use the sitter's color only when white text stays readable on it.
  function theme(hex) {
    var v = [1, 3, 5].map(function (i) { var c = parseInt(hex.substr(i, 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    if (1.05 / (0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] + 0.05) >= 4.5) document.documentElement.style.setProperty('--navy', hex);
  }

  function terms() {
    return h('div', { class: 'notice small' }, h('b', { text: 'Cancellation terms' }),
      h('p', { text: 'If the sitter cancels, you get a full refund. If you cancel 48 hours or more before the visit, you get back the sitter’s price; any service fee is not refunded. If you cancel less than 48 hours before, there is no refund.' }));
  }
  function call(body) {
    return sb.functions.invoke('porchlight-sites', { body: body }).then(function (x) {
      if (x.data && !x.error) return x.data;
      var res = x.error && x.error.context;
      return (res && res.json ? res.json() : Promise.resolve({})).catch(function () { return {}; }).then(function (j) { throw new Error(j.error || 'That did not work. Please try again.'); });
    });
  }
  // Sends the client to Stripe's page to save a card or Cash App. If that fails they land on the visit page to retry.
  function saveMethod(token, failed) {
    call({ action: 'setup', token: token }).then(function (x) { location.href = x.url; }).catch(failed);
  }

  // The sitter's note and photos, once they have sent them.
  function visitReport(token) {
    var slot = h('div'); app.appendChild(slot);
    call({ action: 'report', token: token }).then(function (x) {
      var r = x.report; if (!r) return;
      slot.appendChild(panel(h('h2', { text: 'Visit report' }), r.note ? h('p', { text: r.note, style: 'white-space:pre-wrap' }) : null,
        r.photos.length ? h('div', { class: 'photos' }, r.photos.map(function (u) { return h('a', { href: u, target: '_blank', rel: 'noopener' }, h('img', { src: u, alt: 'Photo from your visit' })); })) : null));
    }).catch(function () {});
  }

  function payView(token) {
    var saved = q.get('saved'); q.delete('saved');
    var before = saved ? call({ action: 'saved', token: token, session: saved }).catch(function () {}) : Promise.resolve();
    before.then(function () { return sb.rpc('porchlight_site_pay_info', { p_token: token }); }).then(function (r) {
      P.clear(app); app.className = 'page narrow stack';
      if (saved) history.replaceState(null, '', location.pathname + '?pay=' + encodeURIComponent(token));
      var d = r.data;
      if (r.error || !d) return app.appendChild(say('We could not find that visit.', true));
      title(d.business_name);
      var box = panel(h('h2', { text: d.service_name }), h('p', { text: when(d.start_at) }),
        h('dl', { class: 'kv' }, h('dt', { text: 'Sitter’s price' }), h('dd', { text: usd(d.price_cents) }),
          d.fee_cents ? h('dt', { text: 'Service fee' }) : null, d.fee_cents ? h('dd', { text: usd(d.fee_cents) }) : null,
          h('dt', { text: 'Total' }), h('dd', { text: usd(d.total_cents) })));
      app.appendChild(box);
      track(token, app);
      if (['accepted', 'paid', 'completed'].indexOf(d.status) >= 0) visitReport(token);
      var err = say('', true); err.hidden = true;
      function fail(e) { err.hidden = false; err.textContent = e.message; box.querySelectorAll('button').forEach(function (b) { b.disabled = false; }); }
      var note = {
        pending: d.proposed_by === 'sitter' ? 'One step left: save a card or Cash App to book these visits.' : 'One step left: save a card or Cash App so your request can be sent.',
        requested: 'Request sent. You will be charged ' + usd(d.total_cents) + (d.series ? ' per visit, about 3 days before each one,' : '') + ' only if the sitter accepts.',
        accepted: d.needs_card ? 'The payment did not go through, so your visit is not confirmed yet. Update your payment method.' : d.charge_after ? 'Booked. Your card is charged on ' + P.fmtDayLong(d.charge_after) + '.' : 'Accepted. Your payment is being confirmed.',
        declined: 'The sitter declined this request. You have not been charged.',
        paid: 'Confirmed and paid. Thank you.', completed: 'Visit completed. Thank you.',
        cancelled: 'This visit is cancelled.' + (d.refund_cents > 0 ? ' A refund of ' + usd(d.refund_cents) + ' is on its way.' : d.refund_cents === 0 ? ' No refund applies.' : ' You were not charged.')
      }[d.status];
      box.appendChild(say(note, d.status === 'declined' || d.status === 'cancelled' || (d.status === 'accepted' && d.needs_card)));
      if (d.can_cancel || d.needs_card) box.appendChild(terms());
      if (d.series) {
        box.appendChild(h('h3', { text: 'All visits in this series' }));
        box.appendChild(h('ul', null, d.series.map(function (v) {
          return h('li', null, h('a', { href: location.pathname + '?pay=' + encodeURIComponent(v.token), text: when(v.start_at) }), ' · ' + (v.status === 'accepted' ? 'booked' : v.status === 'pending' ? 'waiting for your card' : v.status));
        })));
        if (d.status === 'pending') box.appendChild(h('p', { class: 'small', text: (d.proposed_by === 'sitter' ? d.business_name + ' set up these visits for you. ' : '') + 'By saving a card or Cash App you agree to be charged ' + usd(d.total_cents) + ' for each visit, about 3 days before it, under the cancellation terms above. The sitter is an independent business; Porchlight provides this page and collects a service fee.' }));
      }
      if (d.needs_card) {
        var btn = h('button', { class: 'btn', type: 'button', text: d.status === 'pending' ? 'Save card or Cash App' : 'Update payment method' });
        btn.addEventListener('click', function () { btn.disabled = true; err.hidden = true; saveMethod(token, fail); });
        box.appendChild(btn);
      }
      if (d.can_cancel) {
        var back = d.status !== 'paid' ? 'You will not be charged.' : d.refund_if_cancelled > 0 ? 'You will be refunded ' + usd(d.refund_if_cancelled) + '.' : 'This is less than 48 hours ahead, so there is no refund.';
        var x = h('button', { class: 'btn ghost', type: 'button', text: 'Cancel this visit' });
        x.addEventListener('click', function () {
          if (!window.confirm('Cancel this visit? ' + back)) return;
          x.disabled = true; err.hidden = true;
          call({ action: 'cancel', token: token }).then(function () { payView(token); }).catch(fail);
        });
        box.appendChild(x);
      }
      if (d.series && d.series.some(function (v) { return ['pending', 'requested', 'accepted', 'paid'].indexOf(v.status) >= 0 && new Date(v.start_at) > new Date(); })) {
        var all = h('button', { class: 'btn ghost', type: 'button', text: 'Cancel all upcoming visits' });
        all.addEventListener('click', function () {
          if (!window.confirm('Cancel every upcoming visit? Paid visits 48 hours or more ahead get the sitter’s price back. Closer ones are not refunded.')) return;
          all.disabled = true; err.hidden = true;
          call({ action: 'cancel', token: token, all: true }).then(function () { payView(token); }).catch(fail);
        });
        box.appendChild(all);
      }
      box.appendChild(err);
    });
  }

  var SAMPLES = [
    { id: 'x1', name: 'Dog walk', description: 'A relaxed neighborhood walk with fresh water afterwards and a short note on how your dog did.', duration_minutes: 30, total_cents: 2500 },
    { id: 'x2', name: 'Drop-in visit', description: 'A visit at your home for food, water, a potty break or litter scoop, and some company.', duration_minutes: 30, total_cents: 2200 },
    { id: 'x3', name: 'Overnight stay', description: 'Your pets keep their own beds and routine, with evening and morning care.', duration_minutes: 720, overnight: true, total_cents: 8500 }
  ];
  function photo(path) { return P.SUPABASE_URL + '/storage/v1/object/public/porchlight-site-photos/' + path; }
  function initials(name) { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join(''); }
  function band(tint, id) {
    var wrap = h('div', { class: 'wrap' }), el = h('section', { class: 'band' + (tint ? ' tint' : ''), id: id || null }, wrap);
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) wrap.appendChild(arguments[i]);
    app.appendChild(el); return el;
  }
  function length(s) { return s.overnight ? 'Overnight' : s.duration_minutes >= 120 ? s.duration_minutes / 60 + ' hours' : s.duration_minutes + ' minutes'; }

  function pageView(d) {
    P.clear(app); app.className = ''; title(d.business_name); theme(d.color);
    var preview = !d.live, sample = preview && !d.services.length;
    var services = sample ? SAMPLES : d.services;
    var area = d.area ? 'Serving ' + d.area : '';
    if (d.logo_path) { var logo = document.getElementById('logo'); logo.src = photo(d.logo_path); logo.hidden = false; }
    document.getElementById('cta').hidden = !services.length;
    var trust = h('div', { class: 'wrap trust' }, h('span', { class: 'small muted', text: 'Independent sitter, running their own business.' }));
    app.appendChild(trust);
    sb.rpc('porchlight_site_badges', { p_slug: d.slug }).then(function (r) {
      var b = r.data || {};
      [[b.insurance, 'Insured'], [b.bond, 'Bonded'], [b.background, 'Background checked']].forEach(function (x) {
        if (x[0]) trust.appendChild(h('span', { class: 'badge', text: '✓ ' + x[1], title: x[1] === 'Background checked' ? 'Checked ' + x[0] : 'Certificate reviewed by Porchlight, good through ' + x[0] }));
      });
    });
    if (preview) app.appendChild(h('p', { class: 'ribbon', role: 'status', text: 'Preview: only you can see this page until you publish it.' + (sample ? ' Services marked Sample are examples.' : '') }));

    app.appendChild(h('section', { class: 'hero' }, h('div', { class: 'wrap' },
      h('div', null, h('h1', { text: d.headline || d.business_name }),
        h('p', { text: d.business_name + ' cares for your pets in the comfort of home.' + (area ? ' ' + area + '.' : '') }),
        services.length ? h('a', { class: 'btn big', href: '#book', text: 'Book a visit' }) : null),
      h('div', { class: 'arch' }, d.photo_path ? h('img', { src: photo(d.photo_path), alt: d.business_name })
        : h('div', { class: 'mono' }, d.logo_path ? h('img', { src: photo(d.logo_path), alt: '' }) : initials(d.business_name),
            preview ? h('small', { text: 'Your main photo goes here. Add it under My site.' }) : null)))));

    app.appendChild(h('div', { class: 'facts' }, h('ul', null, [
      ['Care at home', 'Pets stay where they are comfortable.'],
      ['Pay only if accepted', 'Your card or Cash App is charged when the sitter says yes.'],
      ['Refund if the sitter cancels', 'You get back everything you paid.'],
      ['Walks you can follow', 'Your sitter can share a live map during a walk.']
    ].map(function (f) { return h('li', null, h('b', { text: f[0] }), h('span', { text: f[1] })); }))));

    if (!services.length) return band(false, null, h('h2', { text: 'Services are coming soon' }), d.contact_email ? h('p', { text: 'Questions? Email ' + d.contact_email + '.' }) : null), footer(d);

    var pick = h('select', { name: 'service_id' }, services.map(function (s) { return h('option', { value: s.id, text: s.name + ' · ' + usd(s.total_cents) }); }));
    var feeNote = d.fee_payer === 'sitter' ? 'No service fee is added to these prices.' : d.fee_payer === 'split' ? 'Prices include your half of the ' + d.fee_pct + '% Porchlight service fee.' : 'Prices include a ' + d.fee_pct + '% Porchlight service fee.';
    band(false, 'services', h('h2', { text: 'Services and rates' }), h('div', { class: 'menu' }, services.map(function (s) {
      return h('article', null,
        h('div', null, h('h3', { class: 'serif' }, s.name, sample ? h('span', { class: 'sample', text: 'Sample' }) : null),
          s.description ? h('p', { text: s.description }) : null, h('p', { class: 'len', text: length(s) })),
        h('div', { class: 'buy' }, h('span', { class: 'price', text: usd(s.total_cents) }),
          h('a', { class: 'btn sm ghost', href: '#book', text: 'Book', 'aria-label': 'Book ' + s.name, onclick: function () { pick.value = s.id; pick.dispatchEvent(new Event('change')); } })));
    })), h('p', { class: 'small muted', style: 'margin-top:14px', text: sample ? 'Sample prices. Yours replace these.' : feeNote }));

    band(true, null, h('h2', { text: 'How booking works' }), h('ol', { class: 'steps' }, [
      ['Pick a time', 'Choose a service and an open day and time on the calendar.'],
      ['Send your request', 'Add your pets’ details and save a card or Cash App. Nothing is charged yet.'],
      ['Get confirmed', 'You are charged when the sitter accepts, and you get an email.']
    ].map(function (x) { return h('li', null, h('b', { text: x[0] }), h('span', { text: x[1] })); })));

    if (d.about || area || d.contact_email) band(false, null, h('div', { class: 'about' },
      h('div', null, h('h2', { text: 'About ' + d.business_name }), h('p', { text: d.about || '' })),
      h('aside', null,
        area ? h('div', null, h('b', { text: 'Where I work' }), h('br'), d.area) : null,
        d.zips && d.zips.length ? h('div', { class: 'small muted', text: 'ZIP codes: ' + d.zips.join(', ') }) : null,
        d.contact_email ? h('div', null, h('b', { text: 'Questions?' }), h('br'), h('a', { href: 'mailto:' + d.contact_email, text: d.contact_email })) : null)));

    function field(label, el) { return h('label', { class: 'f' }, h('span', { text: label }), el); }
    var inp = function (name, type, auto) { return h('input', { name: name, type: type, autocomplete: auto || null, required: true, maxlength: 300 }); };
    var cal = calendar(d.slug, pick, sample);
    var every = h('select', { 'aria-label': 'How often' }, [['0', 'Just once'], ['1', 'Every week'], ['2', 'Every 2 weeks']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
    var dayBoxes = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (n) { return h('input', { type: 'checkbox', 'aria-label': n }); });
    var until = h('input', { type: 'date', min: ymd(addDays(new Date(), 1)), max: ymd(addDays(new Date(), 90)) });
    var rep = h('div', { class: 'stack' }, h('div', { class: 'row' }, dayBoxes.map(function (b) { return h('label', { class: 'check' }, b, h('span', { text: b.getAttribute('aria-label') })); })),
      field('Repeat until (up to 90 days ahead)', until), h('p', { class: 'small muted', text: 'Pick the first date and time above. You save a card once, and each visit is charged about 3 days before it.' }));
    rep.hidden = true;
    every.addEventListener('change', function () {
      rep.hidden = every.value === '0';
      if (!rep.hidden && cal.value() && !dayBoxes.some(function (b) { return b.checked; })) dayBoxes[new Date(cal.value()).getDay()].checked = true;
    });
    var left = h('div', { class: 'card' }, field('Service', pick), cal.el, field('How often', every), rep);
    if (!d.can_book && !preview) {
      band(true, 'book', h('h2', { text: 'Check availability' }), h('div', { class: 'book' }, left,
        h('div', { class: 'card' }, h('h3', { text: 'Online booking opens soon' }),
          h('p', { text: d.contact_email ? 'Found a time that suits you? Email to ask for it.' : 'Please check back shortly.' }),
          d.contact_email ? h('a', { class: 'btn', href: 'mailto:' + d.contact_email, text: 'Email ' + d.business_name }) : null)));
      return footer(d);
    }
    var agree = h('input', { type: 'checkbox', name: 'agreed' });
    var msg = say('', true); msg.hidden = true;
    var send = h('button', { class: 'btn big', type: 'submit', text: 'Continue to payment method' });
    // In a preview the button stays off: the page is not taking requests yet.
    send.disabled = preview;
    var right = h('div', { class: 'card' },
      h('div', { class: 'grid' }, field('Your name', inp('name', 'text', 'name')), field('Email', inp('email', 'email', 'email')), field('Phone', inp('phone', 'tel', 'tel')),
        field('Address', inp('address', 'text', 'street-address')), field('ZIP code', inp('zip', 'text', 'postal-code'))),
      field('About your pets', h('textarea', { name: 'pet_notes', maxlength: 2000 })),
      h('label', { class: 'check' }, agree, h('span', { text: d.business_name + ' is an independent business that provides the care. Porchlight provides this page and collects a service fee. I agree to share these details with the sitter, to the cancellation terms below, and to have my saved card or Cash App charged the price shown if the sitter accepts.' }),
        h('span', null, ' ', h('a', { href: '/legal/terms-of-service', target: '_blank', text: 'Terms' }), ' · ', h('a', { href: '/legal/privacy-policy', target: '_blank', text: 'Privacy' }))),
      terms(), msg, send,
      preview ? h('p', { class: 'small', text: d.can_book ? 'Clients can send requests once you publish.' : 'Clients can send requests once you connect Stripe and publish.' }) : null,
      h('p', { class: 'small muted', text: 'Nothing is charged now. Credit, debit or Cash App. No cash or Venmo.' }));
    var form = h('form', { novalidate: true, class: 'book' }, left, right);
    form.addEventListener('submit', function (e) {
      e.preventDefault(); msg.hidden = true;
      if (preview) return;
      var p = { slug: d.slug, agreed: agree.checked };
      new FormData(form).forEach(function (v, k) { if (k !== 'agreed') p[k] = v; });
      p.start_at = cal.value();
      if (!p.start_at) { msg.textContent = 'Pick a date and time.'; msg.hidden = false; return; }
      if (d.zips && d.zips.length && d.zips.indexOf(String(p.zip || '').trim().slice(0, 5)) < 0) {
        msg.textContent = d.business_name + ' does not serve that ZIP code.' + (d.contact_email ? ' Questions? Email ' + d.contact_email + '.' : '');
        msg.hidden = false; return;
      }
      var repeat = every.value !== '0';
      if (repeat) {
        p.every = Number(every.value); p.until = until.value;
        p.days = dayBoxes.map(function (b, i) { return b.checked ? i : -1; }).filter(function (i) { return i >= 0; });
        if (!p.days.length || !p.until) { msg.textContent = 'Choose the days and an end date.'; msg.hidden = false; return; }
      }
      send.disabled = true;
      sb.rpc(repeat ? 'porchlight_site_series_request' : 'porchlight_site_request', { p: p }).then(function (r) {
        send.disabled = false;
        if (r.error) { msg.textContent = P.errMsg(r.error); msg.hidden = false; cal.reload(); return; }
        send.disabled = true;
        var token = repeat ? r.data.token : r.data;
        if (repeat && r.data.skipped.length) window.alert(r.data.count + ' visits are open. These dates are not and were left out: ' + r.data.skipped.join(', '));
        saveMethod(token, function () { location.href = '/' + d.slug + '?pay=' + token; });
      });
    });
    band(true, 'book', h('h2', { text: 'Book a visit' }), form);
    footer(d);
  }

  function footer(d) {
    var f = document.getElementById('foot'), by = f.querySelector('.by');
    f.insertBefore(h('p', { class: 'serif', text: d.business_name }), by);
    if (d.contact_email) f.insertBefore(h('p', null, h('a', { href: 'mailto:' + d.contact_email, text: d.contact_email })), by);
    f.insertBefore(h('p', null, h('a', { href: '/my-pets', text: 'Already a client? Update your pet and home details' })), by);
  }

  if (q.get('pay')) return payView(q.get('pay'));
  sb.rpc('porchlight_site_public', { p_slug: slug }).then(function (r) {
    if (r.error || !r.data) { app.className = 'page narrow stack'; P.clear(app).appendChild(say('There is no page at this address.', true)); return; }
    pageView(r.data);
  });
})();
