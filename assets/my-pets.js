/* A pet owner's page: pets, house instructions and entry codes, for each sitter they book. */
(function () {
  var P = window.Porchlight, sb = P.sb, h = P.h;
  var app = document.getElementById('app');
  function add(el) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) el.appendChild(arguments[i]); return el; }
  function panel(title) { return add(h('section', { class: 'panel stack' }), h('h2', { text: title })); }
  function field(label, el, hint) { return h('label', { class: 'f' }, h('span', { text: label }), hint ? h('span', { class: 'hint', text: hint }) : null, el); }
  function button(text, fn, cls) { return h('button', { type: 'button', class: 'btn ' + (cls || ''), text: text, onclick: fn }); }
  function rpc(name, args) { return sb.rpc(name, args).then(function (r) { if (r.error) throw r.error; return r.data; }); }
  function fail(e) { P.toast(P.errMsg(e)); }
  function form(fields, values) {
    var inputs = {}, grid = h('div', { class: 'grid' });
    fields.forEach(function (f) {
      var el = f[2] ? h('textarea', { rows: 3, maxlength: f[0] === 'house_notes' ? 3000 : 1000 }) : h('input', { maxlength: 300, autocomplete: 'off' });
      el.value = (values && values[f[0]]) || ''; inputs[f[0]] = el; grid.appendChild(field(f[1], el, f[3]));
    });
    return { el: grid, value: function () { var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; }); return o; } };
  }
  var HOME = [['name', 'Your name'], ['phone', 'Phone'], ['address', 'Address'], ['house_notes', 'House instructions', true, 'Getting in, parking, alarm steps, trash day, what is off limits.']];
  var CODES = [['door_code', 'Door code'], ['lockbox_code', 'Lockbox code'], ['alarm_code', 'Alarm code'], ['wifi', 'Wi-Fi name and password']];
  var PET = [['name', 'Pet name'], ['species', 'Kind of animal'], ['breed', 'Breed'], ['age', 'Age'], ['feeding', 'Feeding', true, 'What, how much, when.'],
    ['medications', 'Medications', true, 'Name, dose, time and how to give it.'], ['vet', 'Vet and phone', true], ['notes', 'Behavior and other notes', true]];

  function household(c) {
    var box = panel('Care by ' + c.sitter), home = form(HOME, c), codes = form(CODES, c.codes || {});
    if (c.visits.length) add(box, add.apply(null, [h('ul')].concat(c.visits.map(function (v) {
      return h('li', { text: P.fmtDay(v.start_at) + ', ' + P.fmtTime(v.start_at) + ' · ' + v.service_name + (v.status === 'paid' ? ' · booked' : ' · not confirmed yet') });
    }))));
    add(box, h('h3', { text: 'Pets' }));
    c.pets.concat([null]).forEach(function (pet) {
      var f = form(PET, pet);
      function save(remove) {
        var p = f.value(); p.client_id = c.client_id; p.id = pet ? pet.id : null; p.remove = !!remove;
        rpc('porchlight_owner_pet_save', { p: p }).then(function () { P.toast(remove ? 'Removed' : 'Saved'); load(); }).catch(fail);
      }
      add(box, add(h('details'), h('summary', { text: pet ? pet.name + (pet.species ? ' (' + pet.species + ')' : '') : 'Add a pet' }), f.el,
        add(h('div', { class: 'row' }), button(pet ? 'Save pet' : 'Add pet', function () { save(false); }, 'sm'),
          pet ? button('Remove', function () { if (window.confirm('Remove ' + pet.name + '?')) save(true); }, 'sm ghost') : null)));
    });
    add(box, h('h3', { text: 'Your home' }), home.el, h('h3', { text: 'Entry codes' }),
      h('p', { class: 'small muted', text: 'Your sitter can see these only from 2 hours before a paid visit until 2 hours after it, and each view is logged. They are deleted 30 days after your last visit. Put codes here, not in the notes. Clear a box and save to remove it.' }),
      codes.el, button('Save home and codes', function () {
        var p = home.value(), k = codes.value(); Object.keys(k).forEach(function (n) { p[n] = k[n]; }); p.client_id = c.client_id;
        rpc('porchlight_owner_save', { p: p }).then(function () { P.toast('Saved'); load(); }).catch(fail);
      }));
    return box;
  }

  function signIn() {
    P.clear(app); document.getElementById('who').hidden = true;
    var email = h('input', { type: 'email', autocomplete: 'email' }), pass = h('input', { type: 'password', autocomplete: 'current-password', minlength: 8 });
    var msg = h('p', { class: 'notice err', role: 'alert' }); msg.hidden = true;
    function go(signup) {
      msg.hidden = true;
      var cred = { email: email.value.trim(), password: pass.value };
      if (signup) cred.options = { emailRedirectTo: location.origin + '/my-pets' };
      (signup ? sb.auth.signUp(cred) : sb.auth.signInWithPassword(cred)).then(function (r) {
        msg.hidden = false;
        if (r.error) { msg.className = 'notice err'; msg.textContent = P.errMsg(r.error); return; }
        if (!r.data.session) { msg.className = 'notice ok'; msg.textContent = 'Check your email to confirm your account, then sign in.'; return; }
        load();
      });
    }
    add(app, add(panel('Your pets and home'), h('p', { class: 'muted', text: 'Use the same email you book with. Your sitter sees your updates right away.' }),
      field('Email', email), field('Password', pass, 'At least 8 characters'), msg,
      add(h('div', { class: 'row' }), button('Sign in', function () { go(false); }), button('Create account', function () { go(true); }, 'ghost')),
      h('p', { class: 'small' }, h('a', { href: '/portal', text: 'Forgot your password? Reset it here.' }))));
  }

  function load() {
    sb.auth.getSession().then(function (res) {
      var session = res.data && res.data.session;
      if (!session) return signIn();
      document.getElementById('who').hidden = false; document.getElementById('who-email').textContent = session.user.email;
      rpc('porchlight_owner_home').then(function (list) {
        P.clear(app);
        if (!list.length) return add(app, add(panel('Nothing here yet'), h('p', { text: 'No sitter has ' + session.user.email + ' on their list. Ask your sitter to add this email, or sign in with the one you booked with.' })));
        list.forEach(function (c) { app.appendChild(household(c)); });
      }).catch(function (e) { P.clear(app); add(app, h('p', { class: 'notice err', role: 'alert', text: P.errMsg(e) })); });
    });
  }
  document.getElementById('signout').addEventListener('click', function () { sb.auth.signOut().then(signIn); });
  load();
})();
