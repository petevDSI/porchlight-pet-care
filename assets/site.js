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

  // Six weeks of days; only days with an opening can be picked, then a time.
  function calendar(slug, pick) {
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
      sb.rpc('porchlight_site_open_days', { p_slug: slug, p_service: pick.value, p_from: ymd(from) }).then(function (r) {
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
      sb.rpc('porchlight_site_slots', { p_slug: slug, p_service: pick.value, p_day: key }).then(function (r) {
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

  function payView(token) {
    var saved = q.get('saved'); q.delete('saved');
    var before = saved ? call({ action: 'saved', token: token, session: saved }).catch(function () {}) : Promise.resolve();
    before.then(function () { return sb.rpc('porchlight_site_pay_info', { p_token: token }); }).then(function (r) {
      P.clear(app);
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
      var err = say('', true); err.hidden = true;
      function fail(e) { err.hidden = false; err.textContent = e.message; box.querySelectorAll('button').forEach(function (b) { b.disabled = false; }); }
      var note = {
        pending: 'One step left: save a card or Cash App so your request can be sent.',
        requested: 'Request sent. You will be charged ' + usd(d.total_cents) + ' only if the sitter accepts.',
        accepted: d.needs_card ? 'The payment did not go through, so your visit is not confirmed yet. Update your payment method.' : 'Accepted. Your payment is being confirmed.',
        declined: 'The sitter declined this request. You have not been charged.',
        paid: 'Confirmed and paid. Thank you.', completed: 'Visit completed. Thank you.',
        cancelled: 'This visit is cancelled.' + (d.refund_cents > 0 ? ' A refund of ' + usd(d.refund_cents) + ' is on its way.' : d.refund_cents === 0 ? ' No refund applies.' : ' You were not charged.')
      }[d.status];
      box.appendChild(say(note, d.status === 'declined' || d.status === 'cancelled' || (d.status === 'accepted' && d.needs_card)));
      if (d.can_cancel || d.needs_card) box.appendChild(terms());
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
      box.appendChild(err);
    });
  }

  function pageView(d) {
    P.clear(app); title(d.business_name); theme(d.color);
    if (!d.live) app.appendChild(say('Preview: only you can see this page until you publish it.', true));
    app.appendChild(panel(
      d.photo_path ? h('img', { src: P.SUPABASE_URL + '/storage/v1/object/public/porchlight-site-photos/' + d.photo_path, alt: d.business_name, style: 'border-radius:14px;max-height:360px;width:100%;object-fit:cover' }) : null,
      h('h1', { class: 'display', text: d.headline || d.business_name }),
      d.area ? h('p', { class: 'muted', text: 'Serving ' + d.area }) : null,
      d.zips && d.zips.length ? h('p', { class: 'small muted', text: 'ZIP codes served: ' + d.zips.join(', ') }) : null,
      d.about ? h('p', { style: 'white-space:pre-line', text: d.about }) : null,
      d.contact_email ? h('p', null, h('a', { href: 'mailto:' + d.contact_email, text: d.contact_email })) : null));
    if (!d.services.length) return app.appendChild(panel(h('p', { text: 'Services are coming soon.' })));
    var feeNote = d.fee_payer === 'sitter' ? 'No service fee is added to these prices.' : d.fee_payer === 'split' ? 'Prices include your half of the ' + d.fee_pct + '% Porchlight service fee.' : 'Prices include a ' + d.fee_pct + '% Porchlight service fee.';
    app.appendChild(panel(h('h2', { text: 'Services' }), h('div', { class: 'list' }, d.services.map(function (s) {
      return h('div', { class: 'item' }, h('div', { class: 'main' }, h('b', { text: s.name }), s.description ? h('span', { class: 'muted', text: s.description }) : null),
        h('span', { class: 'time', text: usd(s.total_cents) }));
    })), h('p', { class: 'small muted', text: feeNote })));

    if (!d.can_book) return app.appendChild(panel(h('h2', { text: 'Online booking is coming soon' }), h('p', { text: d.contact_email ? 'For now, email ' + d.contact_email + '.' : 'Please check back shortly.' })));
    var form = h('form', { class: 'panel stack', novalidate: true });
    var pick = h('select', { name: 'service_id' }, d.services.map(function (s) { return h('option', { value: s.id, text: s.name + ' · ' + usd(s.total_cents) }); }));
    function field(label, el) { return h('label', { class: 'f' }, h('span', { text: label }), el); }
    var inp = function (name, type, auto) { return h('input', { name: name, type: type, autocomplete: auto || null, required: true, maxlength: 300 }); };
    var cal = calendar(d.slug, pick);
    var agree = h('input', { type: 'checkbox', name: 'agreed' });
    var msg = say('', true); msg.hidden = true;
    var send = h('button', { class: 'btn', type: 'submit', text: 'Continue to payment method' });
    [h('h2', { text: 'Request a visit' }),
      h('div', { class: 'grid' }, field('Service', pick), field('Your name', inp('name', 'text', 'name')),
        field('Email', inp('email', 'email', 'email')), field('Phone', inp('phone', 'tel', 'tel')), field('Address', inp('address', 'text', 'street-address')), field('ZIP code', inp('zip', 'text', 'postal-code'))),
      cal.el,
      field('About your pets', h('textarea', { name: 'pet_notes', maxlength: 2000 })),
      h('label', { class: 'check' }, agree, h('span', { text: d.business_name + ' is an independent business that provides the care. Porchlight provides this page and collects a service fee. I agree to share these details with the sitter, to the cancellation terms below, and to have my saved card or Cash App charged the price shown if the sitter accepts.' })),
      terms(),
      msg, send, h('p', { class: 'small muted', text: 'Nothing is charged now. Credit, debit or Cash App. No cash or Venmo.' })
    ].forEach(function (x) { form.appendChild(x); });
    form.addEventListener('submit', function (e) {
      e.preventDefault(); msg.hidden = true;
      var p = { slug: d.slug, agreed: agree.checked };
      new FormData(form).forEach(function (v, k) { if (k !== 'agreed') p[k] = v; });
      p.start_at = cal.value();
      if (!p.start_at) { msg.textContent = 'Pick a date and time.'; msg.hidden = false; return; }
      if (d.zips && d.zips.length && d.zips.indexOf(String(p.zip || '').trim().slice(0, 5)) < 0) {
        msg.textContent = d.business_name + ' does not serve that ZIP code.' + (d.contact_email ? ' Questions? Email ' + d.contact_email + '.' : '');
        msg.hidden = false; return;
      }
      send.disabled = true;
      sb.rpc('porchlight_site_request', { p: p }).then(function (r) {
        send.disabled = false;
        if (r.error) { msg.textContent = P.errMsg(r.error); msg.hidden = false; cal.reload(); return; }
        send.disabled = true;
        saveMethod(r.data, function () { location.href = '/' + d.slug + '?pay=' + r.data; });
      });
    });
    app.appendChild(form);
  }

  if (q.get('pay')) return payView(q.get('pay'));
  sb.rpc('porchlight_site_public', { p_slug: slug }).then(function (r) {
    if (r.error || !r.data) { P.clear(app).appendChild(say('There is no page at this address.', true)); return; }
    pageView(r.data);
  });
})();
