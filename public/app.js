/* ============================================================
   GEN FORWARD site engine
   Loads data/site.yml and renders the page from it, so the team
   can edit all content in /admin without touching code.
   ============================================================ */
(function () {
  document.documentElement.classList.add('js');

  function q(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function has(v) { return v && String(v).trim() !== ''; }
  function set(id, html) { var el = q(id); if (el) el.innerHTML = html; }
  function mailto(email, subject) {
    return 'mailto:' + esc(email) + (subject ? '?subject=' + encodeURIComponent(subject) : '');
  }

  function render(d) {
    d = d || {};
    var email = (d.contact && d.contact.email) || 'hello@genforward.net';

    /* meta */
    if (d.meta) {
      if (has(d.meta.title)) document.title = d.meta.title;
      var md = document.querySelector('meta[name="description"]');
      if (md && has(d.meta.description)) md.setAttribute('content', d.meta.description);
    }

    /* hero */
    var h = d.hero || {};
    set('hero-title', esc(h.title_lead) + ' <em>' + esc(h.title_accent) + '</em>');
    set('hero-sub', esc(h.subtitle));
    set('hero-cta',
      '<a class="btn" href="' + mailto(email, 'I want to join Gen Forward') + '">' + esc(h.cta_primary || 'Join GenF') + '</a>' +
      '<a class="btn ghost" href="#pillars">' + esc(h.cta_secondary || 'Our six pillars') + ' ↗</a>');

    /* strip = pillar names */
    var pillars = d.pillars || [];
    set('strip', pillars.map(function (p) { return '<span>' + esc(p.title) + '</span>'; }).join(''));

    /* about */
    var a = d.about || {};
    set('about-label', esc(a.label || 'About us'));
    set('about-text', esc(a.text));

    /* vision / mission */
    set('vision-text', esc(d.vision));
    set('mission-text', esc(d.mission));

    /* pillars */
    set('pillars-heading', esc(d.pillars_heading));
    set('pillars-sub', esc(d.pillars_sub));
    set('cards', pillars.map(function (p) {
      return '<div class="card"><div class="ic">' + esc(p.icon) + '</div>' +
        '<h3>' + esc(p.title) + '</h3><p>' + esc(p.text) + '</p></div>';
    }).join(''));

    /* join */
    var j = d.join || {};
    set('join-heading', esc(j.heading_lead) + ' <em style="color:var(--lime)">' + esc(j.heading_accent) + '</em>');
    set('join-text', esc(j.text));
    var jc = q('join-cta');
    if (jc) { jc.textContent = j.cta || 'Join GenF'; jc.setAttribute('href', mailto(email, 'I want to join Gen Forward')); }

    /* contact link in nav */
    var cu = q('contact-link');
    if (cu) cu.setAttribute('href', mailto(email));

    /* socials (only render filled links) */
    var s = d.socials || {};
    var soc = '';
    function sb(url, label) { if (has(url)) soc += '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + label + '</a>'; }
    sb(s.instagram, 'Instagram'); sb(s.x, 'X'); sb(s.linkedin, 'LinkedIn');

    /* footer */
    set('footer',
      esc(d.footer || '') +
      ' · <a href="' + mailto(email) + '">' + esc(email) + '</a>' +
      (soc ? ' · ' + soc : ''));

    reveal();
  }

  function reveal() {
    var els = document.querySelectorAll('.reveal');
    if (!('IntersectionObserver' in window)) { els.forEach(function (e) { e.classList.add('in'); }); return; }
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: .1, rootMargin: '0px 0px -5% 0px' });
    els.forEach(function (e) { io.observe(e); });
    setTimeout(function () { els.forEach(function (e) { e.classList.add('in'); }); }, 2500);
  }

  function fail(msg) {
    // Never leave a blank page: if the data file can't load, show something.
    console.error('[GenF] ' + msg);
    document.querySelectorAll('.reveal').forEach(function (e) { e.classList.add('in'); });
  }

  function boot() {
    if (typeof jsyaml === 'undefined') { fail('js-yaml not loaded'); return; }
    fetch('data/site.yml', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) { render(jsyaml.load(t) || {}); })
      .catch(function (e) { fail('could not load data/site.yml: ' + e.message); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
