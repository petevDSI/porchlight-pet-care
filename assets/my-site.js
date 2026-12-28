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
      function save(remove) {
        rpc('porchlight_site_service_save', { p: { id: v ? v.id : null, name: name.value, description: desc.value, price_cents: Math.round(Number(price.value) * 100), remove: !!remove } })
          .then(load).catch(fail);
      }
      return add(h('div', { class: 'item' }), add(h('div', { class: 'grid', style: 'flex:1 1 100%' }), field('Service', name), field('Description', desc), field('Your price ($)', price)),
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
      function set(status) { return function () { rpc('porchlight_site_set_status', { p_request: r.id, p_status: status }).then(load).catch(fail); }; }
      var acts = h('div', { class: 'acts' });
      if (r.status === 'requested') add(acts, button('Accept', set('accepted'), 'sm'), button('Decline', set('declined'), 'sm ghost'));
      if (r.status === 'accepted') add(acts, button('Copy payment link', function () {
        var url = location.origin + '/' + d.site.slug + '?pay=' + r.pay_token;
        navigator.clipboard.writeText(url).then(function () { P.toast('Link copied. Send it to your client.'); }, function () { window.prompt('Copy this link', url); });
      }, 'sm'), button('Cancel', set('cancelled'), 'sm ghost'));
      if (r.status === 'paid') add(acts, button('Mark completed', set('completed'), 'sm'));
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
        add(app, requests(d), siteForm(d), services(d), payments(d));
      }).catch(function (e) { P.clear(app).appendChild(say(P.errMsg(e), true)); });
    });
  }
  document.getElementById('signout').addEventListener('click', function () { sb.auth.signOut().then(signIn); });
  if (/stripe=back/.test(location.search)) sb.functions.invoke('porchlight-sites', { body: { action: 'refresh' } }).then(load); else load();
})();
