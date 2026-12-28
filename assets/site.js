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
  // Use the sitter's color only when white text stays readable on it.
  function theme(hex) {
    var v = [1, 3, 5].map(function (i) { var c = parseInt(hex.substr(i, 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    if (1.05 / (0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] + 0.05) >= 4.5) document.documentElement.style.setProperty('--navy', hex);
  }

  function payView(token) {
    sb.rpc('porchlight_site_pay_info', { p_token: token }).then(function (r) {
      P.clear(app);
      var d = r.data;
      if (r.error || !d) return app.appendChild(say('We could not find that payment link.', true));
      title(d.business_name);
      var box = panel(h('h2', { text: d.service_name }), h('p', { text: when(d.start_at) }),
        h('dl', { class: 'kv' }, h('dt', { text: 'Sitter’s price' }), h('dd', { text: usd(d.price_cents) }),
          h('dt', { text: 'Porchlight booking fee' }), h('dd', { text: usd(d.fee_cents) }),
          h('dt', { text: 'Total' }), h('dd', { text: usd(d.total_cents) })));
      app.appendChild(box);
      if (d.status === 'paid' || d.status === 'completed') return box.appendChild(say('Paid. Thank you.'));
      if (q.get('done')) return box.appendChild(say('Thank you. Your payment is being confirmed.'));
      if (!d.can_pay) return box.appendChild(say('This request is not ready for payment.', true));
      var err = say('', true); err.hidden = true;
      var btn = h('button', { class: 'btn', type: 'button', text: 'Pay ' + usd(d.total_cents) + ' by card' });
      btn.addEventListener('click', function () {
        btn.disabled = true; err.hidden = true;
        sb.functions.invoke('porchlight-sites', { body: { action: 'checkout', token: token } }).then(function (x) {
          if (x.data && x.data.url) { location.href = x.data.url; return; }
          btn.disabled = false; err.hidden = false; err.textContent = 'Card payment is not open yet. Please contact your sitter.';
        });
      });
      box.appendChild(btn); box.appendChild(err);
    });
  }

  function pageView(d) {
    P.clear(app); title(d.business_name); theme(d.color);
    if (!d.live) app.appendChild(say('Preview: only you can see this page until you publish it.', true));
    app.appendChild(panel(
      d.photo_path ? h('img', { src: P.SUPABASE_URL + '/storage/v1/object/public/porchlight-site-photos/' + d.photo_path, alt: d.business_name, style: 'border-radius:14px;max-height:360px;width:100%;object-fit:cover' }) : null,
      h('h1', { class: 'display', text: d.headline || d.business_name }),
      d.area ? h('p', { class: 'muted', text: 'Serving ' + d.area }) : null,
      d.about ? h('p', { style: 'white-space:pre-line', text: d.about }) : null,
      d.contact_email ? h('p', null, h('a', { href: 'mailto:' + d.contact_email, text: d.contact_email })) : null));
    if (!d.services.length) return app.appendChild(panel(h('p', { text: 'Services are coming soon.' })));
    app.appendChild(panel(h('h2', { text: 'Services' }), h('div', { class: 'list' }, d.services.map(function (s) {
      return h('div', { class: 'item' }, h('div', { class: 'main' }, h('b', { text: s.name }), s.description ? h('span', { class: 'muted', text: s.description }) : null),
        h('span', { class: 'time', text: usd(s.total_cents) }));
    })), h('p', { class: 'small muted', text: 'Prices include a ' + d.fee_pct + '% Porchlight booking fee.' })));

    var form = h('form', { class: 'panel stack', novalidate: true });
    var pick = h('select', { name: 'service_id' }, d.services.map(function (s) { return h('option', { value: s.id, text: s.name + ' · ' + usd(s.total_cents) }); }));
    function field(label, el) { return h('label', { class: 'f' }, h('span', { text: label }), el); }
    var inp = function (name, type, auto) { return h('input', { name: name, type: type, autocomplete: auto || null, required: true, maxlength: 300 }); };
    var agree = h('input', { type: 'checkbox', name: 'agreed' });
    var msg = say('', true); msg.hidden = true;
    var send = h('button', { class: 'btn', type: 'submit', text: 'Send request' });
    [h('h2', { text: 'Request a visit' }),
      h('div', { class: 'grid' }, field('Service', pick), field('Date and time', inp('start_at', 'datetime-local')), field('Your name', inp('name', 'text', 'name')),
        field('Email', inp('email', 'email', 'email')), field('Phone', inp('phone', 'tel', 'tel')), field('Address', inp('address', 'text', 'street-address'))),
      field('About your pets', h('textarea', { name: 'pet_notes', maxlength: 2000 })),
      h('label', { class: 'check' }, agree, h('span', { text: d.business_name + ' is an independent business that provides the care. Porchlight provides this page and takes payment fees. I agree to share these details with the sitter.' })),
      msg, send, h('p', { class: 'small muted', text: 'Nothing is charged now. You pay after the sitter accepts.' })
    ].forEach(function (x) { form.appendChild(x); });
    form.addEventListener('submit', function (e) {
      e.preventDefault(); msg.hidden = true;
      var p = { slug: d.slug, agreed: agree.checked };
      new FormData(form).forEach(function (v, k) { if (k !== 'agreed') p[k] = v; });
      var t = new Date(p.start_at);
      if (!p.start_at || isNaN(t)) { msg.textContent = 'Pick a date and time.'; msg.hidden = false; return; }
      p.start_at = t.toISOString(); send.disabled = true;
      sb.rpc('porchlight_site_request', { p: p }).then(function (r) {
        send.disabled = false;
        if (r.error) { msg.textContent = P.errMsg(r.error); msg.hidden = false; return; }
        P.clear(form).appendChild(say('Request sent. ' + d.business_name + ' will reply with a payment link if the time works.'));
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
