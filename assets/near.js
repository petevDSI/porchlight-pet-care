/* "Sitters near you" on the home page. The server guesses a large city from the visitor's connection; a ZIP
   code gives an exact answer. If anything fails, the ZIP box and the rest of the page still work. */
(function () {
  var list = document.getElementById('near-list'), label = document.getElementById('near-label'), form = document.getElementById('zip-form');
  if (!list || !form) return;
  function el(tag, text, attrs) {
    var n = document.createElement(tag); if (text) n.textContent = text;
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }
  function card(href, title, line) {
    var a = el('a', '', { href: href, 'class': 'sitter' });
    a.appendChild(el('b', title)); a.appendChild(el('span', line));
    return a;
  }
  function show(d) {
    list.textContent = '';
    if (label) label.textContent = 'Pet sitting near ' + d.near;
    d.sitters.forEach(function (s) {
      list.appendChild(card('/' + encodeURIComponent(s.slug), s.name, (s.area ? s.area + ' · ' : '') + (s.miles < 1 ? 'under 1 mile' : 'about ' + s.miles + ' miles')));
    });
    if (!d.sitters.length) {
      var p = el('p', 'No sitters listed near ' + d.near + ' yet. Know a great one? ');
      p.appendChild(el('a', 'Invite them to set up a page', { href: '/for-sitters' }));
      p.appendChild(document.createTextNode('. Need care? '));
      p.appendChild(el('a', 'Tell us where you are', { href: '/quote?type=local' }));
      list.appendChild(p);
    }
  }
  function say(t) { list.textContent = ''; list.appendChild(el('p', t)); }
  function ask(zip) {
    return fetch('/api/geo' + (zip ? '?zip=' + encodeURIComponent(zip) : '')).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }
  var typed = false;
  form.addEventListener('submit', function (e) {
    e.preventDefault(); typed = true;
    var zip = document.getElementById('zip').value.trim();
    if (!/^\d{5}$/.test(zip)) return say('Enter a 5-digit ZIP code.');
    ask(zip).then(function (d) { if (d.ok) show(d); else say('We do not recognize that ZIP code.'); })
      .catch(function () { say('Search is not working right now. Please try again.'); });
  });
  ask().then(function (d) { if (d.ok && !typed) show(d); }).catch(function () {});
})();
