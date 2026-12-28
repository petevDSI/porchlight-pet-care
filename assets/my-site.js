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
  var watch = null, lock = null, lastSent = 0, walkId = null;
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

  function areas(d) {
    var box = add(panel('Service area'), h('p', { class: 'small muted', text: 'List the ZIP codes you serve. Clients outside them cannot send a request. Leave empty for no limit.' }));
    var z = h('textarea', { rows: 3, 'aria-label': 'ZIP codes you serve', placeholder: '28012, 28120' });
    z.value = (d.site.zips || []).join(', ');
    return add(box, z, button('Save area', function () {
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
    var form = add(panel('Your own pet sitting page, free'), h('p', { class: 'muted', text: 'Clients pay your price plus a small Porchlight fee. Sign in or create an account.' }),
      field('Email', email), field('Password', pass, 'At least 8 characters'), msg,
      add(h('div', { class: 'row' }), button('Sign in', function () { go(false); }), button('Create account', function () { go(true); }, 'ghost')),
      h('p', { class: 'small' }, h('a', { href: '/portal', text: 'Forgot your password? Reset it in the portal.' })));
    app.appendChild(form);
  }

  function siteForm(d) {
    var s = d.site || {};
    var f = {
      business_name: input(s.business_name, { maxlength: 80 }), slug: input(s.slug, { maxlength: 40 }),
      headline: input(s.headline, { maxlength: 140 }), area: input(s.area, { maxlength: 200 }),
      contact_email: input(s.contact_email, { type: 'email', maxlength: 200 }), color: input(s.color || '#14233B', { type: 'color' }),
      about: h('textarea', { maxlength: 3000 })
    };
    f.about.value = s.about || '';
    var pub = h('input', { type: 'checkbox' }); pub.checked = !!s.published;
    var terms = h('input', { type: 'checkbox' });
    var msg = say('', true); msg.hidden = true;
    var box = add(panel(d.site ? 'Your page' : 'Create your page'),
      add(h('div', { class: 'grid' }), field('Business name', f.business_name), field('Page name', f.slug, 'porchlightpetcare.com/your-name'),
        field('Headline', f.headline), field('Towns you serve', f.area), field('Email shown to clients', f.contact_email), field('Color', f.color, 'Darker colors work best')),
      field('About you', f.about),
      d.site ? add(h('label', { class: 'check' }), pub, h('span', { text: 'Publish my page' })) : add(h('label', { class: 'check' }), terms,
        h('span', { text: 'I run my own business, I am responsible for the care, insurance and taxes, and I accept that Porchlight adds a ' + d.fee_pct + '% fee to what clients pay. Card processing fees come out of my price.' })),
      msg,
      button(d.site ? 'Save' : 'Create page', function () {
        msg.hidden = true;
        var p = {}; Object.keys(f).forEach(function (k) { p[k] = f[k].value; });
        if (d.site) p.published = pub.checked; else p.accept_terms = terms.checked;
        rpc('porchlight_site_save', { p: p }).then(function () { P.toast('Saved'); load(); }).catch(function (e) { msg.textContent = P.errMsg(e); msg.hidden = false; });
      }));
    if (d.site) {
      var file = h('input', { type: 'file', accept: 'image/*' });
      file.addEventListener('change', function () {
        if (!file.files[0]) return;
        P.shrinkImage(file.files[0], 1600, 0.82).then(function (blob) {
          var path = s.id + '/' + P.uuid() + '.jpg';
          return sb.storage.from('porchlight-site-photos').upload(path, blob, { contentType: blob.type || 'image/jpeg' }).then(function (r) {
            if (r.error) throw r.error; return rpc('porchlight_site_set_photo', { p_path: path });
          });
        }).then(function () { P.toast('Photo saved'); }).catch(fail);
      });
      add(box, field('Photo or logo', file), h('p', null, h('a', { href: '/' + s.slug, target: '_blank', rel: 'noopener', text: 'View my page' })));
    }
    return box;
  }

  function services(d) {
    var box = add(panel('Services and prices'), h('p', { class: 'small muted', text: 'Enter your price. Clients see it with the ' + d.fee_pct + '% fee added.' }));
    function row(v) {
      var name = input(v && v.name, { maxlength: 80, 'aria-label': 'Service name' }), desc = input(v && v.description, { maxlength: 300, 'aria-label': 'Short description' });
      var price = input(v ? v.price_cents / 100 : '', { type: 'number', min: 5, max: 2000, step: '0.01', 'aria-label': 'Your price in dollars' });
      var mins = input(v ? v.duration_minutes : 30, { type: 'number', min: 15, max: 720, step: 15, 'aria-label': 'Length in minutes' });
      var night = h('input', { type: 'checkbox' }); night.checked = !!(v && v.overnight);
      function save(remove) {
        rpc('porchlight_site_service_save', { p: { id: v ? v.id : null, name: name.value, description: desc.value, price_cents: Math.round(Number(price.value) * 100), duration_minutes: Number(mins.value), overnight: night.checked, remove: !!remove } })
          .then(load).catch(fail);
      }
      return add(h('div', { class: 'item' }), add(h('div', { class: 'grid', style: 'flex:1 1 100%' }), field('Service', name), field('Description', desc), field('Your price ($)', price), field('Minutes', mins), add(h('label', { class: 'check' }), night, h('span', { text: 'Overnight stay' }))),
        add(h('div', { class: 'acts' }), button(v ? 'Save' : 'Add service', function () { save(false); }, 'sm'), v ? button('Remove', function () { save(true); }, 'sm ghost') : null));
    }
    d.services.forEach(function (v) { box.appendChild(row(v)); });
    box.appendChild(row(null));
    return box;
  }

  function payments(d) {
    var box = panel('Getting paid');
    function call(action) {
      return sb.functions.invoke('porchlight-sites', { body: { action: action } }).then(function (r) {
        if (r.error || !r.data) throw new Error('Card payments are not open yet.');
        return r.data;
      });
    }
    if (d.site.charges_enabled) return add(box, say('Your Stripe account is ready to take cards.'));
    add(box, h('p', { text: 'Connect your own Stripe account so client payments go to you.' }),
      add(h('div', { class: 'row' }), button(d.site.has_stripe ? 'Finish Stripe setup' : 'Connect Stripe', function () { call('onboard').then(function (x) { location.href = x.url; }).catch(fail); }),
        d.site.has_stripe ? button('Check status', function () { call('refresh').then(load).catch(fail); }, 'ghost') : null));
    return box;
  }

  function requests(d) {
    var box = panel('Requests');
    if (!d.requests.length) return add(box, h('p', { class: 'muted', text: 'No requests yet.' }));
    d.requests.forEach(function (r) {
      function set(status) { return function () { rpc('porchlight_site_set_status', { p_request: r.id, p_status: status }).then(function () { flush(); load(); }).catch(fail); }; }
      var acts = h('div', { class: 'acts' });
      if (r.status === 'requested') add(acts, button('Accept', set('accepted'), 'sm'), button('Decline', set('declined'), 'sm ghost'));
      if (r.status === 'accepted') add(acts, button('Copy payment link', function () {
        var url = location.origin + '/' + d.site.slug + '?pay=' + r.pay_token;
        navigator.clipboard.writeText(url).then(function () { P.toast('Link copied. Send it to your client.'); }, function () { window.prompt('Copy this link', url); });
      }, 'sm'), button('Cancel', set('cancelled'), 'sm ghost'));
      if (r.status === 'paid') add(acts, button('Mark completed', set('completed'), 'sm'));
      var open = d.open_walk && d.open_walk.request_id === r.id;
      var near = Math.abs(new Date(r.start_at) - Date.now()) < 24 * 3600e3;
      if (open) add(acts, button('End walk', function () { rpc('porchlight_site_walk_end', { p_walk: d.open_walk.id }).then(function () { stopWatch(); load(); }).catch(fail); }, 'sm'));
      else if (near && (r.status === 'accepted' || r.status === 'paid')) add(acts, button('Start GPS walk', function () { beginWalk(r.id); }, 'sm ghost'));
      if (open) add(acts, h('span', { class: 'small', text: 'Sharing location. Keep this page open and the screen on.' }));
      box.appendChild(add(h('div', { class: 'item' }), add(h('div', { class: 'main' },
        h('b', { text: r.service_name + ' · ' + P.fmtDay(r.start_at) + ', ' + P.fmtTime(r.start_at) }),
        h('span', { text: r.client_name + ' · ' + r.client_phone + ' · ' + r.client_email }),
        h('span', { class: 'muted', text: r.address }), r.pet_notes ? h('span', { class: 'muted', text: r.pet_notes }) : null,
        h('span', { class: 'small', text: 'Your price ' + usd(r.price_cents) + ' · client pays ' + usd(r.total_cents) })),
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
        add(app, requests(d), calendarPanel(d), areas(d), hours(d), siteForm(d), services(d), payments(d));
        if (d.open_walk) startWatch(d.open_walk.id);
      }).catch(function (e) { P.clear(app).appendChild(say(P.errMsg(e), true)); });
    });
  }
  document.getElementById('signout').addEventListener('click', function () { stopWatch(); sb.auth.signOut().then(signIn); });
  if (/stripe=back/.test(location.search)) sb.functions.invoke('porchlight-sites', { body: { action: 'refresh' } }).then(load); else load();
})();
