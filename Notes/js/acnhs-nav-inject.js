/**
 * acnhs-nav-inject.js
 * Upgrades any HTML note page that uses the old .note-header pattern
 * to the full ACNHS premium site-nav + doc-hero design system.
 *
 * Included automatically via <script src="../js/acnhs-nav-inject.js" defer>
 * on all note pages. No per-file edits needed.
 */
(function () {

  /* Skip nav injection when this page is loaded inside an iframe
     (e.g. EKG strip files embedded in EKG.html). */
  if (window !== window.top) return;

  /* ─── 1. INJECT GOOGLE FONTS if not present ─────────────────── */
  function ensureFonts() {
    if (document.querySelector('link[href*="Playfair+Display"]')) return;
    var lk = document.createElement('link');
    lk.rel = 'stylesheet';
    lk.href = 'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@700;800&family=Inter:wght@300;400;500;600;700;800&display=swap';
    document.head.appendChild(lk);
  }

  /* ─── 2. INJECT NAV + HERO CSS (once per page) ───────────────── */
  var STYLE_ID = 'acnhs-nav-inject-styles';

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = [
      /* reset body for nav height */
      'body.acnhs-nav-injected { font-family: \'Inter\', system-ui, -apple-system, sans-serif !important; }',
      'body.acnhs-nav-injected { padding-top: 72px !important; }',

      /* ── NAV ── */
      '.acnhs-site-nav {',
      '  position: fixed; top: 0; left: 0; right: 0; height: 72px;',
      '  background: rgba(2,10,24,0.96);',
      '  backdrop-filter: blur(24px) saturate(1.5);',
      '  -webkit-backdrop-filter: blur(24px) saturate(1.5);',
      '  border-bottom: 1px solid rgba(201,168,76,0.22);',
      '  box-shadow: 0 4px 32px rgba(0,0,0,0.6);',
      '  z-index: 2000;',
      '}',
      '.acnhs-nav-inner {',
      '  max-width: 1200px; margin: 0 auto; height: 100%;',
      '  padding: 0 40px;',
      '  display: flex; align-items: center; justify-content: space-between; gap: 20px;',
      '}',
      '.acnhs-nav-brand {',
      '  display: flex; align-items: center; gap: 12px;',
      '  text-decoration: none; flex-shrink: 0;',
      '}',
      '.acnhs-nav-logo {',
      '  width: 34px; height: 34px; border-radius: 50%;',
      '  border: 1.5px solid rgba(201,168,76,0.35);',
      '  object-fit: contain; padding: 2px;',
      '  flex-shrink: 0;',
      '}',
      '.acnhs-nav-brand-text { line-height: 1.2; }',
      '.acnhs-nav-brand-text .acnhs-t1 {',
      '  font-family: \'Playfair Display\', Georgia, serif;',
      '  font-size: 13.5px; font-weight: 700;',
      '  color: #c9a84c; letter-spacing: .01em; display: block;',
      '}',
      '.acnhs-nav-brand-text .acnhs-t2 {',
      '  font-size: 9.5px; font-weight: 600;',
      '  color: #4a4030; letter-spacing: .06em;',
      '  text-transform: uppercase; display: block;',
      '}',
      '.acnhs-nav-crumb {',
      '  display: flex; align-items: center; gap: 6px;',
      '  font-size: 11px; font-weight: 700; letter-spacing: .07em;',
      '  text-transform: uppercase; color: #4a4030;',
      '  flex: 1; justify-content: center;',
      '}',
      '.acnhs-nav-crumb .sep { color: #c9a84c; }',
      '.acnhs-nav-crumb .curr { color: #d4b56a; }',
      '.acnhs-nav-back {',
      '  display: inline-flex; align-items: center; gap: 7px;',
      '  background: rgba(201,168,76,0.08);',
      '  border: 1px solid rgba(201,168,76,0.28);',
      '  color: #d4b56a;',
      '  padding: 8px 20px; border-radius: 999px;',
      '  font-size: 12px; font-weight: 700; letter-spacing: .04em;',
      '  text-decoration: none;',
      '  transition: background .2s, border-color .2s, color .2s, transform .2s, box-shadow .2s;',
      '  flex-shrink: 0; white-space: nowrap;',
      '}',
      '.acnhs-nav-back:hover {',
      '  background: rgba(201,168,76,0.16);',
      '  border-color: #c9a84c; color: #fff;',
      '  transform: translateY(-1px);',
      '  box-shadow: 0 6px 18px rgba(201,168,76,0.18);',
      '}',

      /* ── HERO ── */
      '.acnhs-doc-hero {',
      '  position: relative;',
      '  max-width: 880px; margin: 0 auto;',
      '  padding: 52px 40px 44px;',
      '  border-bottom: 1px solid rgba(201,168,76,0.22);',
      '  margin-bottom: 48px;',
      '  overflow: hidden;',
      '}',
      '.acnhs-doc-hero::before {',
      '  content: \'\'; position: absolute; top: -80px; right: -80px;',
      '  width: 340px; height: 340px;',
      '  background: radial-gradient(circle, rgba(201,168,76,.07), transparent 65%);',
      '  pointer-events: none;',
      '}',
      '.acnhs-doc-hero::after {',
      '  content: \'\'; position: absolute; bottom: -1px; left: 0;',
      '  width: 100px; height: 2px;',
      '  background: linear-gradient(90deg, #c9a84c, transparent);',
      '}',
      '.acnhs-hero-eyebrow {',
      '  display: inline-flex; align-items: center; gap: 8px;',
      '  background: rgba(201,168,76,0.08);',
      '  border: 1px solid rgba(201,168,76,0.28);',
      '  color: #d4b56a;',
      '  font-size: 10px; font-weight: 800; letter-spacing: .14em;',
      '  text-transform: uppercase; padding: 6px 14px;',
      '  border-radius: 999px; margin-bottom: 18px;',
      '}',
      '.acnhs-hero-eyebrow::before {',
      '  content: \'\'; width: 6px; height: 6px;',
      '  background: #c9a84c; border-radius: 50%;',
      '}',
      '.acnhs-hero-title {',
      '  font-family: \'Playfair Display\', Georgia, serif;',
      '  font-size: clamp(1.85rem, 4vw, 2.7rem);',
      '  font-weight: 800; color: #f0ece3;',
      '  letter-spacing: -.4px; line-height: 1.15;',
      '  margin-bottom: 14px;',
      '}',
      '.acnhs-hero-subtitle {',
      '  font-size: 15px; color: #8a8070;',
      '  line-height: 1.7; max-width: 640px;',
      '  margin-bottom: 22px;',
      '}',
      '.acnhs-hero-meta {',
      '  display: flex; align-items: center; gap: 16px;',
      '  flex-wrap: wrap; font-size: 11px; font-weight: 600;',
      '  color: #4a4030; letter-spacing: .04em; text-transform: uppercase;',
      '}',
      '.acnhs-hero-pill {',
      '  display: inline-flex; align-items: center; gap: 5px;',
      '  background: rgba(255,255,255,.04);',
      '  border: 1px solid rgba(255,255,255,.07);',
      '  padding: 4px 12px; border-radius: 999px;',
      '}',

      /* ── NAV ACTION BUTTONS ── */
      '.acnhs-print-btn, .acnhs-invert-btn {',
      '  display: inline-flex; align-items: center; gap: 7px;',
      '  background: rgba(201,168,76,0.08);',
      '  border: 1px solid rgba(201,168,76,0.28);',
      '  color: #d4b56a;',
      '  padding: 8px 16px; border-radius: 999px;',
      '  font-size: 12px; font-weight: 700; letter-spacing: .04em;',
      '  cursor: pointer;',
      '  transition: background .2s, border-color .2s, color .2s, transform .2s, box-shadow .2s;',
      '  flex-shrink: 0; white-space: nowrap;',
      '}',
      '.acnhs-print-btn:hover, .acnhs-invert-btn:hover, .acnhs-invert-btn[aria-pressed="true"] {',
      '  background: rgba(201,168,76,0.16);',
      '  border-color: #c9a84c; color: #fff;',
      '  transform: translateY(-1px);',
      '  box-shadow: 0 6px 18px rgba(201,168,76,0.18);',
      '}',
      '.acnhs-print-btn svg, .acnhs-invert-btn svg { flex-shrink: 0; }',

      /* ── DEFAULT (dark) MODE SAFETY NET ──
         Some notes have custom callout cards with an inline pastel background
         (e.g. .position-card style="background: linear-gradient(#dbeafe...)")
         and no matching dark-theme override, leaving light card bg + muted
         light-gray theme text = illegible. Neutralise to a navy card so the
         existing --text-secondary/--text-primary rules stay readable.
         Specificity kept at ~0 via :where(:not(...)) so it NEVER outranks any
         file's own class-based dark styling (e.g. .tube-card, .tube-card.gtube). */
      'body:where(:not(.acnhs-color-inverted)) :where([class*="-box"], [class*="-card"], [class*="-section"], [class*="-panel"]) {',
      '  background: linear-gradient(135deg, #051427, #0b2748) !important;',
      '  background-image: linear-gradient(135deg, #051427, #0b2748) !important;',
      '}',

      /* ── LIGHT / COLOR-INVERT READING MODE ── */
      'body.acnhs-color-inverted {',
      '  --bg: #ffffff !important; --bg-1: #ffffff !important; --bg-2: #ffffff !important;',
      '  --surface: #ffffff !important; --surface-2: #ffffff !important; --surface-3: #f6f7f9 !important;',
      '  --card: #ffffff !important; --panel: #ffffff !important; --cell-dark: #ffffff !important; --cell-dark-2: #ffffff !important;',
      '  --text: #111111 !important; --ink: #111111 !important; --text-main: #111111 !important; --muted: #4b5563 !important;',
      '  --line: rgba(17,24,39,0.22) !important; --border: rgba(17,24,39,0.22) !important;',
      '  background: #ffffff !important; color: #111111 !important;',
      '}',
      'body.acnhs-color-inverted, body.acnhs-color-inverted :where(.container, main, article, section, .paper-wrap, .paper, .card, .body, .note-box, .content, .note-body, .page-wrap, .summary-card, .insulin-row, .alert, .doc-header, table, tbody, tr, td) {',
      '  background-color: #ffffff !important; background-image: none !important; color: #111111 !important; box-shadow: none !important;',
      '}',
      'body.acnhs-color-inverted :where(.doc-header) { border-bottom-color: rgba(17,24,39,0.15) !important; box-shadow: 0 2px 12px rgba(0,0,0,0.06) !important; }',
      /* Most notes define `h1:not(.doc-header h1) { color: var(--gold-200) !important }`
         whose :not() argument inflates its specificity above the generic :where()
         invert rule above, so the hero title (.acnhs-hero-title is an <h1>) stays gold
         on the white invert background. Match the same real (non-:where) selector,
         scoped under body.acnhs-color-inverted, to out-specificity it. */
      'body.acnhs-color-inverted h1:not(.doc-header h1) { color: #1e293b !important; }',
      /* Generic fallback for any custom callout class (e.g. .overview, .tip, .focus-box,
         .tube-card, .position-card, .assessment-box, .tips-section) that a note page
         defines locally without its own light-mode override. Matched by class-name
         suffix pattern so future custom boxes are covered automatically. Kept at low
         (:where) specificity so any file-specific body.acnhs-color-inverted override
         still wins and renders unchanged. */
      'body.acnhs-color-inverted :where([class*="-box"], [class*="-card"], [class*="-section"], [class*="-panel"], .overview, .tip, .nclex-tip, .general-care) {',
      '  background: #ffffff !important; background-image: none !important; box-shadow: none !important;',
      '}',
      'body.acnhs-color-inverted :where(p, li, span, div, td, th, label, small, h1, h2, h3, h4, h5, h6) { color: #111111 !important; text-shadow: none !important; }',
      'body.acnhs-color-inverted :where(.title-row, .head, .subhead, .note-head, .section-title, .section-heading, thead, th, .table-header) {',
      '  background: #f1f5f9 !important; background-image: none !important; color: #111111 !important; border-color: rgba(17,24,39,0.22) !important;',
      '}',
      'body.acnhs-color-inverted :where(.diff-head) { background: #fde8f0 !important; background-image: none !important; color: #7a1a3a !important; border-color: rgba(180,30,60,0.25) !important; }',
      'body.acnhs-color-inverted :where(.diff-box) { background: #fff8fb !important; background-image: none !important; color: #111111 !important; }',
      'body.acnhs-color-inverted :where(.diff-emph) { color: #7a1a3a !important; }',
      'body.acnhs-color-inverted :where(.section-intro, .alert, .badge, .note-tag, .acnhs-hero-pill, .acnhs-hero-eyebrow) { background: #f8fafc !important; color: #111111 !important; border-color: rgba(17,24,39,0.22) !important; }',
      'body.acnhs-color-inverted :where(.acnhs-site-nav) { background: rgba(255,255,255,0.96) !important; border-bottom-color: rgba(17,24,39,0.18) !important; box-shadow: 0 4px 24px rgba(15,23,42,0.12) !important; }',
      'body.acnhs-color-inverted :where(.acnhs-doc-hero) { background: #ffffff !important; border-bottom-color: rgba(17,24,39,0.18) !important; }',
      'body.acnhs-color-inverted .acnhs-doc-hero::before { display: none !important; }',
      'body.acnhs-color-inverted :where(.acnhs-nav-back, .acnhs-print-btn, .acnhs-invert-btn) { background: #ffffff !important; border-color: rgba(17,24,39,0.24) !important; color: #111111 !important; box-shadow: none !important; }',
      'body.acnhs-color-inverted .acnhs-invert-btn[aria-pressed="true"] { background: #e8f0ff !important; border-color: #2563eb !important; color: #0f3b86 !important; }',
      'body.acnhs-color-inverted :where(b, strong, .blue-word, .emph, .highlight, .key-term, .term) { color: #0a4a8a !important; font-weight: 800 !important; }',
      'body.acnhs-color-inverted :where(.danger-word, .red, .alert-red, .critical, .warning, [class*="danger"], [class*="red"]) { color: #b91c1c !important; }',
      'body.acnhs-color-inverted :where(a, .gold, .teal, .cyan, .purple) { color: #0a4a8a !important; }',
      'body.acnhs-color-inverted :where(svg, path, rect, circle, polyline, line) { color: inherit; }',

      /* ── PRINT ── */
      '@media print { .acnhs-site-nav { display: none !important; } body.acnhs-nav-injected { padding-top: 0 !important; } }',

      /* ── MOBILE ≤ 768 px ── */
      '@media (max-width: 768px) {',
      '  body.acnhs-nav-injected { padding-top: 56px !important; }',
      '  .acnhs-site-nav { height: 56px; }',
      /* hide brand — center the 3 action buttons symmetrically */
      '  .acnhs-nav-inner { height: 56px; padding: 0 20px; gap: 12px; justify-content: center; }',
      '  .acnhs-nav-brand { display: none; }',
      '  .acnhs-nav-crumb { display: none; }',
      /* back button: compact pill */
      '  .acnhs-nav-back { padding: 8px 20px; font-size: 12px; gap: 6px; }',
      /* icon-only invert + print buttons, equal size to back */
      '  .acnhs-invert-btn span, .acnhs-print-btn span { display: none; }',
      '  .acnhs-invert-btn, .acnhs-print-btn { padding: 8px 14px; }',
      '  .acnhs-doc-hero { padding: 28px 16px 24px; margin-bottom: 24px; }',
      '  .acnhs-hero-title { font-size: 1.45rem; }',
      '  .acnhs-hero-subtitle { font-size: 13px; }',
      '}'
    ].join('\n');
    document.head.appendChild(s);
  }

  /* ─── 3. BUILD PORTAL URL (same logic as med-abbr-tooltip.js) ── */
  function buildPortalUrl() {
    try {
      var href = window.location.href;
      var notesIdx = href.search(/\/[Nn]otes\//);
      if (notesIdx !== -1) return href.slice(0, notesIdx) + '/student-portal.html';
      var origin = window.location.origin;
      if (origin && origin !== 'null') return origin + '/student-portal.html';
      var parts = window.location.pathname.split('/');
      parts.pop(); parts.pop(); parts.pop();
      return 'file://' + parts.join('/') + '/student-portal.html';
    } catch (e) {
      return '/student-portal.html';
    }
  }

  /* ─── 4. BUILD LOGO URL relative to note depth ───────────────── */
  function buildLogoUrl() {
    try {
      var href = window.location.href;
      var notesIdx = href.search(/\/[Nn]otes\//);
      if (notesIdx !== -1) return href.slice(0, notesIdx) + '/Notes/img/acnhs-seal.png';
    } catch (e) {}
    return '';
  }

  /* ─── 5. MAIN: replace .note-header with premium nav + hero ─── */
  function upgradeHeader() {
    /* Skip if nav already injected */
    if (document.querySelector('.acnhs-site-nav')) return;

    /* textContent drops <br> line breaks, which glued the two parts of a title together
       ("Spinal Cord Injury (SCI)" + "Spinal Shock ..." became "...(SCI)Spinal Shock ...").
       Turn every line break into a space and collapse repeated whitespace. */
    function _plainText(el) {
      if (!el) return '';
      var clone = el.cloneNode(true);
      Array.prototype.forEach.call(clone.querySelectorAll('br'), function (br) {
        br.parentNode.replaceChild(document.createTextNode(' '), br);
      });
      return clone.textContent.replace(/\s+/g, ' ').trim();
    }

    var oldHeader = document.querySelector('header.note-header');
    var category, title, subtitle;

    if (oldHeader) {
      /* ── Old-style header: extract from <header class="note-header"> ── */
      var tagEl      = oldHeader.querySelector('.note-tag, .category, [class*="tag"]');
      var titleEl    = oldHeader.querySelector('h1');
      var subtitleEl = oldHeader.querySelector('.subtitle, p.subtitle, .note-subtitle');

      category = tagEl      ? _plainText(tagEl)      : 'ACNHS Notes';
      title    = titleEl    ? _plainText(titleEl)     : document.title.replace(/\s*[\|–-].*$/, '').trim();
      subtitle = subtitleEl ? _plainText(subtitleEl)  : '';
    } else {
      /* ── New-style: bare <h1> + <p class="subtitle"> directly in body ── */
      var h1El  = document.querySelector('body > div h1, body > h1, .container h1, header h1');
      var subEl = document.querySelector('body > div p.subtitle, body > p.subtitle, .container p.subtitle, header p.subtitle');

      /* Try to infer category from page title or subtitle text */
      var rawTitle = document.title || '';
      var dashIdx  = rawTitle.search(/[\|–-]/);
      category = dashIdx !== -1 ? rawTitle.slice(dashIdx + 1).trim() : 'ACNHS Notes';
      title    = h1El  ? _plainText(h1El)  : rawTitle.replace(/\s*[\|–-].*$/, '').trim();
      subtitle = subEl ? _plainText(subEl).replace(/^Maternal Health\s*[·\-]\s*/i, '').trim() : '';

      /* Hide the bare h1 + subtitle so they don't double-render under the hero */
      if (h1El)  h1El.style.display  = 'none';
      if (subEl) subEl.style.display = 'none';
    }

    var portalUrl = buildPortalUrl();
    var logoUrl   = buildLogoUrl();

    /* ── Build the nav ── */
    var nav = document.createElement('nav');
    nav.className = 'acnhs-site-nav';
    nav.setAttribute('aria-label', 'Primary');
    nav.innerHTML =
      '<div class="acnhs-nav-inner">' +
        '<a href="' + portalUrl + '" class="acnhs-nav-brand">' +
          (logoUrl ? '<img class="acnhs-nav-logo" src="' + logoUrl + '" alt="ACNHS Seal" onerror="this.style.display=\'none\'">' : '') +
          '<div class="acnhs-nav-brand-text">' +
            '<span class="acnhs-t1">Armenian College of Nursing</span>' +
            '<span class="acnhs-t2">&amp; Health Sciences</span>' +
          '</div>' +
        '</a>' +
        '<nav class="acnhs-nav-crumb" aria-label="Breadcrumb">' +
          '<span>ACNHS</span>' +
          '<span class="sep">&rsaquo;</span>' +
          '<span>Notes</span>' +
          '<span class="sep">&rsaquo;</span>' +
          '<span class="curr">' + _esc(category) + '</span>' +
        '</nav>' +
        '<a href="' + portalUrl + '" class="acnhs-nav-back">' +
          '<svg width="13" height="13" viewBox="0 0 13 13" fill="none" aria-hidden="true">' +
            '<path d="M8 2.5L4 6.5L8 10.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
          '</svg>' +
          '&#8592; Back to Portal' +
        '</a>' +
        '<button class="acnhs-invert-btn" type="button" aria-pressed="false" title="Invert note colors">' +
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<circle cx="12" cy="12" r="9"/>' +
            '<path d="M12 3v18"/>' +
            '<path d="M12 21a9 9 0 0 0 0-18" fill="currentColor" stroke="none" opacity="0.28"/>' +
          '</svg>' +
          '<span>Invert</span>' +
        '</button>' +
        '<button class="acnhs-print-btn" onclick="acnhsPrintNote()" title="Print this note">' +
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<polyline points="6 9 6 2 18 2 18 9"/>' +
            '<path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>' +
            '<rect x="6" y="14" width="12" height="8"/>' +
          '</svg>' +
          '<span>Print</span>' +
        '</button>' +
      '</div>';

    /* ── Build the hero ── */
    var hero = document.createElement('div');
    hero.className = 'acnhs-doc-hero';
    hero.innerHTML =
      '<div class="acnhs-hero-eyebrow">' + _esc(category) + '</div>' +
      '<h1 class="acnhs-hero-title">' + _esc(title) + '</h1>' +
      (subtitle ? '<p class="acnhs-hero-subtitle">' + _esc(subtitle) + '</p>' : '') +
      '<div class="acnhs-hero-meta">' +
        '<span class="acnhs-hero-pill">ACNHS &middot; 2026</span>' +
        '<span class="acnhs-hero-pill">Study Guide</span>' +
      '</div>';

    /* ── Replace old header OR prepend to body ── */
    if (oldHeader) {
      var parent = oldHeader.parentNode;
      parent.insertBefore(nav, oldHeader);
      parent.insertBefore(hero, oldHeader);
      parent.removeChild(oldHeader);
    } else {
      /* No old header — prepend nav + hero at the very top of <body> */
      document.body.insertBefore(hero, document.body.firstChild);
      document.body.insertBefore(nav, document.body.firstChild);
    }

    /* ── Mark body so padding-top CSS kicks in ── */
    document.body.classList.add('acnhs-nav-injected');

    /* ── Wire up click listeners for portal navigation ── */
    [nav.querySelector('.acnhs-nav-brand'), nav.querySelector('.acnhs-nav-back')].forEach(function (el) {
      if (!el) return;
      el.addEventListener('click', function (e) {
        e.preventDefault();
        if (window.opener && !window.opener.closed) {
          try { window.opener.focus(); window.close(); return; } catch(e2) {}
        }
        window.location.href = portalUrl;
      });
    });

  }

  /* ─── 6. HTML-escape helper ─────────────────────────────────── */
  function _esc(str) {
    return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ─── 6a. COLOR INVERT / LIGHT READING MODE ────────────────── */
  var COLOR_INVERT_KEY = 'acnhs:color-inverted';

  function getColorInvertPreference() {
    try { return localStorage.getItem(COLOR_INVERT_KEY) === '1'; }
    catch (e) { return false; }
  }

  function setColorInvertPreference(enabled) {
    try { localStorage.setItem(COLOR_INVERT_KEY, enabled ? '1' : '0'); }
    catch (e) {}
  }

  function applyColorInvert(enabled) {
    document.body.classList.toggle('acnhs-color-inverted', !!enabled);
    var btn = document.querySelector('.acnhs-invert-btn');
    if (!btn) return;
    btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    btn.setAttribute('title', enabled ? 'Return to dark colors' : 'Invert note colors');
    var label = btn.querySelector('span');
    if (label) label.textContent = enabled ? 'Dark' : 'Invert';
  }

  function initColorInvertToggle() {
    applyColorInvert(getColorInvertPreference());
    var btn = document.querySelector('.acnhs-invert-btn');
    if (!btn || btn.__acnhsInvertWired) return;
    btn.__acnhsInvertWired = true;
    btn.addEventListener('click', function () {
      var enabled = !document.body.classList.contains('acnhs-color-inverted');
      setColorInvertPreference(enabled);
      applyColorInvert(enabled);
    });
  }

  /* ─── 6b. Get student name from URL params (portal passes ?studentName=) ── */
  function _getStudentName() {
    try {
      // 1. URL param — portal appends ?studentName= when opening the note
      var fromUrl = new URLSearchParams(window.location.search).get('studentName');
      if (fromUrl && fromUrl.trim()) return fromUrl.trim();

      // 2. Fallback: portal caches session in localStorage under 'arnoma:auth:user'
      //    and the full session under 'arnoma:auth:session'
      var sessionRaw = localStorage.getItem('arnoma:auth:session');
      if (sessionRaw) {
        try {
          var session = JSON.parse(sessionRaw);
          var name = session && session.user && (session.user.user_metadata && session.user.user_metadata.full_name || session.user.email);
          if (name && name.trim()) return name.trim();
        } catch (e) {}
      }
      // 3. Try the plain email key
      var email = localStorage.getItem('arnoma:auth:user');
      if (email && email.trim()) return email.trim();

      return 'Student';
    } catch (e) { return 'Student'; }
  }

  /* ─── 6c. Check if the current session is the admin — no watermark ── */
  var ADMIN_EMAILS_NO_WM = ['hrachfilm@gmail.com'];
  function _isAdminSession() {
    try {
      // Check URL param first (admin panel passes ?adminView=1 as a hint)
      if (new URLSearchParams(window.location.search).get('adminView') === '1') return true;
      // Check localStorage session email
      var sessionRaw = localStorage.getItem('arnoma:auth:session');
      if (sessionRaw) {
        var session = JSON.parse(sessionRaw);
        var email = session && session.user && session.user.email;
        if (email && ADMIN_EMAILS_NO_WM.indexOf(email.toLowerCase().trim()) !== -1) return true;
      }
      var plainEmail = localStorage.getItem('arnoma:auth:user');
      if (plainEmail && ADMIN_EMAILS_NO_WM.indexOf(plainEmail.toLowerCase().trim()) !== -1) return true;
      return false;
    } catch (e) { return false; }
  }

  /* ─── 6c-1. PRINT KIT ───────────────────────────────────────── */
  // Shared page setup for every printed / exported note (also used by the notes that build
  // their own print document): ISO 216 page size, official-document margins, a running
  // ACNHS header (seal + institution + note title), a footer with "Page X of Y" on every
  // page, and page-break rules that keep headings, cards, images and short tables whole.
  // Page numbers use CSS page-margin boxes (Chrome/Edge 131+); other browsers get the
  // Paged.js polyfill so the numbering still prints.
  var PRINT_LAYOUTS = {
    A4:  { size: 'A4 portrait',  w: 210, h: 297 },
    A4L: { size: 'A4 landscape', w: 297, h: 210, landscape: true },
    A3L: { size: 'A3 landscape', w: 420, h: 297, landscape: true }
  };
  var PRINT_MARGIN_MM = { top: 20, right: 15, bottom: 16, left: 15, firstTop: 12 };   // page 1 has the letterhead instead of a running header
  var PRINT_BRAND = { navy: '#1a2e54', gold: '#c9a84c', goldText: '#8a6318', ink: '#1a1612' };
  var PRINT_FONT = '"Inter", "Helvetica Neue", Arial, sans-serif';
  var PAGEDJS_URL = 'https://unpkg.com/pagedjs@0.4.3/dist/paged.polyfill.min.js';
  var _printLogoData = '';

  function printLogoUrl() {
    if (_printLogoData) return _printLogoData;
    try {
      var href = window.location.href;
      var notesIdx = href.search(/\/[Nn]otes\//);
      if (notesIdx !== -1) return href.slice(0, notesIdx) + '/Notes/images/acnhs-seal.png';
    } catch (e) {}
    return '';
  }
  // The print document is a blob: page, so the seal is embedded as a data URL when it can be fetched.
  function preloadPrintLogo() {
    var url = printLogoUrl();
    if (!url || !/^https?:/i.test(url) || !window.fetch || !window.FileReader) return;
    fetch(url).then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {
      if (!b) return;
      var fr = new FileReader();
      fr.onload = function () { _printLogoData = String(fr.result || ''); };
      fr.readAsDataURL(b);
    }).catch(function () {});
  }
  function _cssString(s, max) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    if (max && s.length > max) s = s.slice(0, max - 1).trim() + '\u2026';
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\3c ') + '"';
  }
  /* Browsers without page-margin boxes (Safari, Firefox) print through Paged.js, which draws fixed-size
     pages. Safari scales each one to the paper width and crops whatever is left below, so an A4 page on
     US Letter paper loses its bottom strip and footer. A Letter-shaped portrait page fits either paper. */
  var PAGED_PORTRAIT = { size: 'letter portrait', w: 215.9, h: 279.4 };
  function _layout(opts) {
    var L = PRINT_LAYOUTS[(opts && opts.layout) || 'A4'] || PRINT_LAYOUTS.A4;
    return (!L.landscape && !window.CSSMarginRule) ? PAGED_PORTRAIT : L;
  }

  function printPageCss(opts) {
    opts = opts || {};
    var L = _layout(opts), M = PRINT_MARGIN_MM, B = PRINT_BRAND;
    var logo = opts.logo || printLogoUrl();
    var contentW = L.w - M.left - M.right;
    var rule = '0.5pt solid ' + B.gold;
    /* the margins keep the header and footer rules clear of the page content */
    var headBox = 'vertical-align: bottom; padding-bottom: 2.6mm; margin-bottom: 5mm; border-bottom: ' + rule + ';';
    var footBox = 'vertical-align: top; padding-top: 2.4mm; margin-top: 4mm; border-top: ' + rule + ';';
    return [
      '@page {',
      '  size: ' + L.size + ';',
      '  margin: ' + M.top + 'mm ' + M.right + 'mm ' + M.bottom + 'mm ' + M.left + 'mm;',
      '  background: #ffffff;',
      '  @top-left { content: "Armenian College of Nursing & Health Sciences"; font: 700 7.5pt/1.2 ' + PRINT_FONT + '; color: ' + B.navy + '; letter-spacing: .03em; ' +
           (logo ? 'background: url("' + logo + '") no-repeat left bottom 1.4mm / 7mm 7mm; padding-left: 9mm; ' : '') + headBox + ' }',
      '  @top-right { content: ' + _cssString(opts.title || '', 70) + '; font: 600 7.5pt/1.2 ' + PRINT_FONT + '; color: ' + B.goldText + '; text-align: right; ' + headBox + ' }',
      '  @bottom-left { content: "ACNHS \u00b7 NCLEX-RN Study Materials \u00b7 Confidential"; font: 500 7pt/1.2 ' + PRINT_FONT + '; color: #5f5648; ' + footBox + ' }',
      '  @bottom-center { content: ' + _cssString(opts.isAdmin ? '' : (opts.printDate || '')) + '; font: 500 7pt/1.2 ' + PRINT_FONT + '; color: #5f5648; ' + footBox + ' }',
      '  @bottom-right { content: "Page " counter(page) " of " counter(pages); font: 700 7.5pt/1.2 ' + PRINT_FONT + '; color: ' + B.navy + '; text-align: right; ' + footBox + ' }',
      '}',
      /* Page 1 carries the full letterhead, so the running header starts on page 2 */
      '@page :first {',
      '  margin-top: ' + M.firstTop + 'mm;',
      '  @top-left { content: none; background: none; border: none; }',
      '  @top-right { content: none; border: none; }',
      '}',

      /* dark-theme notes set color-scheme: dark, which would paint the page margins dark */
      'html { color-scheme: light !important; background: #ffffff !important; }',
      /* ── Pagination ── */
      'html { orphans: 3; widows: 3; }',
      /* real headings and heading-style blocks (.subhead, .note-head, .card-title, …) stay with what follows */
      'h1, h2, h3, h4, h5, h6, .section-title, caption, dt, thead, .head, .subhead, [class*="-head"], [class*="title"] {',
      '  break-after: avoid !important; page-break-after: avoid !important;',
      '  break-inside: avoid !important; page-break-inside: avoid !important;',
      '}',
      '.card, .alert, .insulin-row, .overview, .tip, .nclex-tip, .general-care, figure, picture, img, svg, canvas, video,',
      'pre, blockquote, li, tr, [class*="-box"], [class*="-card"], [class*="-panel"], [class*="-item"], [class*="-row"] {',
      '  break-inside: avoid !important; page-break-inside: avoid !important;',
      '}',
      /* a label paragraph stays with the table, list or image it introduces */
      'p:has(+ table), p:has(+ ul), p:has(+ ol), p:has(+ figure), p:has(+ img), p:has(+ .table-wrap) { break-after: avoid !important; page-break-after: avoid !important; }',
      '.acnhs-keep { break-inside: avoid !important; page-break-inside: avoid !important; }',
      /* blocks taller than half a page may split (keeping them whole would leave large empty gaps) */
      '.acnhs-may-break { break-inside: auto !important; page-break-inside: auto !important; }',
      /* trailing spacing after the last block must not spill onto an empty extra page */
      'body { padding-bottom: 0 !important; }',
      'body > :last-child, .print-document > :last-child, .note-body > :last-child, .container > :last-child { margin-bottom: 0 !important; padding-bottom: 0 !important; }',
      'thead { display: table-header-group !important; }',
      'tfoot { display: table-footer-group !important; }',
      'img, canvas, video { max-width: 100% !important; height: auto !important; max-height: ' + (L.h - M.top - M.bottom - 15) + 'mm !important; object-fit: contain; }',
      'svg { max-width: 100% !important; }',
      'td, th { overflow-wrap: anywhere; }',
      '.acnhs-fit { max-width: 100% !important; min-width: 0 !important; }',
      'table.acnhs-fit { table-layout: fixed !important; width: 100% !important; }',
      /* measure blocks at the printed content width before printing */
      'html.acnhs-measure body { width: ' + contentW + 'mm !important; margin: 0 auto !important; }',
      /* Paged.js fallback: watermark copy on each rendered page */
      '.pagedjs_pagebox { position: relative; }',
      '.pagedjs_pagebox > .arnoma-wm-page { position: absolute; inset: 0; pointer-events: none; z-index: 9999; overflow: hidden; }',
      '.pagedjs_pagebox > .arnoma-wm-page svg { width: 100%; height: 100%; }',
      /* landscape notes: some print panels (macOS, VS Code's browser, Safari) open in portrait regardless of the page setting */
      '.acnhs-orient-note { position: sticky; top: 0; z-index: 10000; margin: 0 0 12px; padding: 9px 14px; border-radius: 8px; background: ' + B.navy + '; color: #fff; font: 600 9.5pt/1.4 ' + PRINT_FONT + '; border-left: 4px solid ' + B.gold + '; }',
      '@media print { .acnhs-orient-note { display: none !important; } }',
      /* VS Code's built-in browser prints on the Mac's default paper (US Letter, portrait) and ignores the page setting */
      '.acnhs-orient-modal { position: fixed; inset: 0; z-index: 10001; display: flex; align-items: center; justify-content: center; background: rgba(15, 23, 42, 0.55); }',
      '.acnhs-orient-card { width: min(460px, 92vw); padding: 22px 24px 20px; border-radius: 12px; background: #fff; color: #1f2937; border-top: 4px solid ' + B.gold + '; box-shadow: 0 18px 48px rgba(0,0,0,0.3); font: 400 10.5pt/1.5 ' + PRINT_FONT + '; }',
      '.acnhs-orient-card h2 { margin: 0 0 8px; color: ' + B.navy + '; font-size: 13pt; }',
      '.acnhs-orient-card ol { margin: 8px 0 12px; padding-left: 20px; }',
      '.acnhs-orient-card p { margin: 0 0 14px; color: #4b5563; font-size: 9.5pt; }',
      '.acnhs-orient-card button { display: block; width: 100%; padding: 10px; border: 0; border-radius: 8px; background: ' + B.navy + '; color: #fff; font: 700 10.5pt ' + PRINT_FONT + '; cursor: pointer; }',
      '@media print { .acnhs-orient-modal { display: none !important; } }'
    ].join('\n');
  }

  // Script for the print document: unclip scroll areas, repeat table headers, decide what may
  // split across pages (measured at the printed width), wait for fonts and images, then print.
  function printFinishScript(opts) {
    var L = _layout(opts), M = PRINT_MARGIN_MM;
    var cfg = { h: L.h - M.top - M.bottom, paged: PAGEDJS_URL, landscape: !!L.landscape };
    return '<script>\n(' + function (CFG) {
      var MM = 96 / 25.4;
      var KEEP = '.card, .alert, .insulin-row, .overview, .tip, .nclex-tip, .general-care, figure, pre, blockquote, li, table, ' +
                 '[class*="-box"], [class*="-card"], [class*="-panel"], [class*="-item"], [class*="-row"]';
      function each(list, fn) { Array.prototype.forEach.call(list, fn); }
      function prepare() {
        var root = document.documentElement;
        root.classList.add('acnhs-measure');
        each(document.body.getElementsByTagName('*'), function (el) {
          if (el.closest('.arnoma-wm')) return;
          var cs = window.getComputedStyle(el);
          if (/(auto|scroll)/.test(cs.overflowX + ' ' + cs.overflowY)) {
            el.style.setProperty('overflow', 'visible', 'important');
            el.style.setProperty('max-height', 'none', 'important');
          }
          if (cs.position === 'sticky' || cs.position === 'fixed') el.style.setProperty('position', 'static', 'important');
        });
        each(document.querySelectorAll('table'), function (t) {
          if (t.tHead || !t.rows.length) return;
          var r = t.rows[0];
          if (!r.cells.length || !Array.prototype.every.call(r.cells, function (c) { return c.tagName === 'TH'; })) return;
          t.createTHead().appendChild(r);
        });
        var bodyW = document.body.getBoundingClientRect().width;
        each(document.body.getElementsByTagName('*'), function (el) {
          if (el.closest('.arnoma-wm') || el.closest('svg')) return;
          if (el.getBoundingClientRect().width > bodyW + 1) el.classList.add('acnhs-fit');
        });
        var limit = CFG.h * MM * 0.5;
        each(document.querySelectorAll(KEEP), function (el) {
          var h = el.getBoundingClientRect().height;
          if (h > limit) el.classList.add('acnhs-may-break');
          else if (el.tagName === 'TABLE') el.classList.add('acnhs-keep');
        });
        /* a note's own "keep together" rule on a block taller than half a page would only push it to the
           next page and leave a large gap, since it has to split anyway */
        each(document.body.getElementsByTagName('*'), function (el) {
          if (el.classList.contains('acnhs-may-break') || el.closest('.arnoma-wm, .arnoma-cover')) return;
          if (/avoid/.test(window.getComputedStyle(el).breakInside) && el.getBoundingClientRect().height > limit) el.classList.add('acnhs-may-break');
        });
                /* unnamed callouts (a bordered or shaded box with no class) stay whole when they fit in half a page */
        each(document.body.querySelectorAll('div, section, aside'), function (el) {
          if (el.classList.contains('acnhs-may-break') || el.closest('.arnoma-wm, .arnoma-cover')) return;
          var cs = window.getComputedStyle(el);
          var boxed = (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') ||
                      (parseFloat(cs.borderLeftWidth) > 0 && cs.borderLeftStyle !== 'none') ||
                      !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor);
          if (boxed && el.getBoundingClientRect().height <= limit) el.classList.add('acnhs-keep');
        });
        root.classList.remove('acnhs-measure');
      }
      function ready() {
        var waits = [];
        if (document.fonts && document.fonts.ready) waits.push(document.fonts.ready);
        each(document.images, function (img) {
          if (!img.complete) waits.push(new Promise(function (res) { img.onload = img.onerror = res; }));
        });
        return Promise.race([Promise.all(waits), new Promise(function (res) { setTimeout(res, 4000); })]).then(function () {
          /* an image file that does not exist prints as a broken icon; leave it out instead */
          each(document.images, function (img) { if (img.complete && !img.naturalWidth) img.style.setProperty('display', 'none', 'important'); });
        });
      }
      var printed = false;
      function go() {
        if (printed) return; printed = true;
        setTimeout(function () { window.focus(); window.print(); }, 60);
      }
      function paged() {
        var wm = document.querySelector('.arnoma-wm');
        if (wm) wm.parentNode.removeChild(wm);
        window.PagedConfig = { auto: false };
        var s = document.createElement('script');
        var timer = setTimeout(go, 15000);
        s.src = CFG.paged;
        s.onerror = function () { clearTimeout(timer); go(); };
        s.onload = function () {
          try {
            window.PagedPolyfill.preview().then(function () {
              if (wm) each(document.querySelectorAll('.pagedjs_pagebox'), function (box) {
                var c = wm.cloneNode(true); c.className = 'arnoma-wm-page'; box.appendChild(c);
              });
              clearTimeout(timer); go();
            }, function () { clearTimeout(timer); go(); });
          } catch (e) { clearTimeout(timer); go(); }
        };
        document.head.appendChild(s);
      }
      function start() {
        if (CFG.landscape && !document.querySelector('.acnhs-orient-note')) {
          var note = document.createElement('div');
          note.className = 'acnhs-orient-note';
          note.textContent = 'Landscape document \u2014 if the print window shows Portrait, set Layout / Orientation to Landscape (A4).';
          document.body.insertBefore(note, document.body.firstChild);
        }
        ready().then(function () {
          try { prepare(); } catch (e) {}
          var launch = window.CSSMarginRule ? go : paged;
          if (!(CFG.landscape && /Electron\/|\bCode\/\d/.test(navigator.userAgent))) { launch(); return; }
          var modal = document.createElement('div');
          modal.className = 'acnhs-orient-modal';
          modal.innerHTML = '<div class="acnhs-orient-card"><h2>Landscape document</h2>' +
            'This browser does not pass the page setting to the Mac print panel. In the panel that opens next:' +
            '<ol><li>Click <b>Show Details</b> if the options are hidden.</li>' +
            '<li>Set <b>Paper Size</b> to <b>A4</b>.</li>' +
            '<li>Set <b>Orientation</b> to <b>Landscape</b>.</li></ol>' +
            '<p>Chrome or Edge apply A4 landscape automatically.</p>' +
            '<button type="button">Continue to print</button></div>';
          modal.querySelector('button').addEventListener('click', function () {
            modal.parentNode.removeChild(modal);
            launch();
          });
          document.body.appendChild(modal);
        });
      }
      if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
    }.toString() + ')(' + JSON.stringify(cfg) + ');\n<\/script>\n';
  }

  window.ACNHSPrint = {
    logoUrl: printLogoUrl,
    pageCss: printPageCss,
    headCss: function (opts) { return '<style id="acnhs-print-pages">\n' + printPageCss(opts) + '\n</style>\n'; },
    finish: printFinishScript
  };

  /* ─── 6c. PRINT NOTE ────────────────────────────────────────── */
  // Opens a print window that mirrors the exact page HTML layout.
  // Carries ALL original <style> and <link rel=stylesheet> tags verbatim,
  // then overlays a @media print override that converts the dark theme to
  // a clean, elite, white-paper university document — preserving all
  // card/table/badge/grid layout exactly as it appears on screen.
  // Topped with a premium print cover header (logo, institution, title,
  // student, date) and a diagonal ARNOMA watermark.

  window.acnhsPrintNote = function () {
    var isAdmin     = _isAdminSession();
    var studentName = _getStudentName();
    var noteTitle   = (document.querySelector('.acnhs-hero-title') || document.querySelector('h1') || {}).textContent
                   || document.title || 'Class Notes';
    noteTitle = noteTitle.trim();
    var category    = (document.querySelector('.acnhs-hero-eyebrow') || {}).textContent || 'Clinical Notes';
    category = category.trim();
    var printDate   = new Date().toLocaleDateString('en-US', { year:'numeric', month:'long', day:'numeric' });
    var wmText      = isAdmin ? '' : ('ARNOMA \u00b7 ' + studentName + ' \u00b7 ' + printDate);

    /* ── 1. Collect original <style> blocks — skip guard + nav-inject styles ── */
    var styleBlocks = '';
    var SKIP_STYLE_IDS = ['acnhs-guard-hide', 'acnhs-nav-inject-styles'];
    document.querySelectorAll('style').forEach(function(s) {
      if (SKIP_STYLE_IDS.indexOf(s.id) !== -1) return;
      /* Also skip any style whose text contains the guard rule */
      if (s.textContent.indexOf('display:none!important') !== -1 &&
          s.textContent.indexOf('body') !== -1 &&
          s.textContent.length < 80) return;
      styleBlocks += '<style>' + s.textContent + '</style>\n';
    });

    /* ── 2. Google Fonts only — skip external/relative links (may be cross-origin) ── */
    var linkBlocks = '<link rel="preconnect" href="https://fonts.googleapis.com">\n' +
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,600;0,700;0,800;1,700&family=Inter:wght@300;400;500;600;700;800&display=swap">\n';

    /* ── 3. Collect the inner content HTML (skip nav/hero/guard layers) ── */
    var contentHtml = '';
    /* Priority: .note-body > .container > main > all body children */
    var contentRoot = document.querySelector('.note-body')
                   || document.querySelector('.container')
                   || document.querySelector('main');

    if (contentRoot) {
      contentHtml = contentRoot.outerHTML;
    } else {
      /* Walk body children, skip injected chrome */
      var skipPfx = ['acnhs-site-nav','acnhs-doc-hero','page-shield'];
      var skipIds  = ['acnhs-guard-hide'];
      for (var ci = 0; ci < document.body.childNodes.length; ci++) {
        var ch = document.body.childNodes[ci];
        if (ch.nodeType !== 1) continue;
        var chCls = ch.className || '';
        var chId  = ch.id || '';
        var skip  = false;
        for (var si = 0; si < skipPfx.length; si++) { if (chCls.indexOf(skipPfx[si]) !== -1) { skip = true; break; } }
        for (var si2 = 0; si2 < skipIds.length; si2++) { if (chId === skipIds[si2]) { skip = true; break; } }
        if (!skip) contentHtml += ch.outerHTML;
      }
    }

    /* The note's own scripts must not run in the print copy (the site nav script would add its 72px top
       padding there, and with the <base> below their relative paths would now resolve and load). */
    var stripTmp = document.createElement('div');
    stripTmp.innerHTML = contentHtml;
    Array.prototype.forEach.call(stripTmp.querySelectorAll('script, noscript'), function (el) { el.parentNode.removeChild(el); });
    contentHtml = stripTmp.innerHTML;

    /* ── 4. Resolve logo URL for the print header ── */
    var logoUrl = printLogoUrl();

    /* ── 5. Build the print document as a Blob URL (avoids document.write restriction on file://) ── */

    /* CSS custom-property overrides: remap dark vars to light-paper equivalents */
    var printOverride = [
      /* ── Force all backgrounds/colors to print exactly as specified ── */
      '* { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }',

      /* ── CRITICAL: force body visible — overrides the note-guard display:none ── */
      'body { display: block !important; visibility: visible !important; opacity: 1 !important; }',

      /* ── Root variable light-mode remap ── */
      ':root {',
      '  --bg: #ffffff !important;',
      '  --surface: #f8f6f2 !important;',
      '  --card: #ffffff !important;',
      '  --border: #d4c9b0 !important;',
      '  --gold: #8a6318 !important;',
      '  --gold-dim: #c9a84c !important;',
      '  --teal: #0f6b72 !important;',
      '  --teal-dark: #084f55 !important;',
      '  --text: #1a1612 !important;',
      '  --muted: #4a4540 !important;',
      '  --red: #8b1c1c !important;',
      '  --green: #1a5c30 !important;',
      '  --yellow: #7a5c10 !important;',
      '  --blue: #1a3a7a !important;',
      '}',

      /* ── Base document ── */
      'html, body {',
      '  background: #fff !important;',
      '  color: #1a1612 !important;',
      '  font-family: "Inter", "Segoe UI", system-ui, sans-serif !important;',
      '  font-size: 10.5pt !important;',
      '  line-height: 1.5 !important;',
      '  padding: 0 !important;',
      '  margin: 0 !important;',
      '  max-width: none !important;',
      '}',

      /* ── Hide injected chrome entirely ── */
      '.acnhs-site-nav, .acnhs-doc-hero, .acnhs-print-btn,',
      '.note-back, .back-btn, .note-header,',
      '#acnhs-guard-hide, .page-shield { display: none !important; }',

      /* ── Layout containers ── */
      /* ACNHS-DARK-THEME-v1 notes set `.container { background: var(--navy-800) !important }`
         directly on the element; the html/body white-bg rule above doesn't cascade
         through an opaque background layer, so it must be neutralised explicitly. */
      '.container, .note-body {',
      '  max-width: 100% !important;',
      '  padding: 0 !important;',
      '  margin: 0 !important;',
      '  background: #ffffff !important;',
      '  background-image: none !important;',
      '  box-shadow: none !important;',
      '  border: none !important;',
      '}',

      /* ── Section titles ── */
      '.section-title {',
      '  color: #8a6318 !important;',
      '  font-size: 8.5pt !important;',
      '  font-weight: 800 !important;',
      '  letter-spacing: .14em !important;',
      '  text-transform: uppercase !important;',
      '  margin: 20px 0 9px !important;',
      '  padding-bottom: 5px !important;',
      '  border-bottom: 1.5px solid #d4c9b0 !important;',
      '  display: flex !important;',
      '  align-items: center !important;',
      '  gap: 8px !important;',
      '}',
      '.section-title::after { background: #d4c9b0 !important; }',

      /* ── Cards ── */
      '.card {',
      '  background: #fafaf8 !important;',
      '  border: 1.5px solid #d4c9b0 !important;',
      '  border-radius: 8px !important;',
      '  padding: 13px 16px !important;',
      '  margin-bottom: 11px !important;',
      '  break-inside: avoid !important;',
      '}',
      '.card h3 { color: #1a1612 !important; font-size: 11.5pt !important; margin-bottom: 8px !important; }',
      '.card.gold { border-color: #c9a84c !important; background: #fffdf4 !important; }',
      '.card.gold h3 { color: #7a5010 !important; }',
      '.card.red  { border-color: #c0392b !important; background: #fff8f8 !important; }',
      '.card.red  h3 { color: #8b1c1c !important; }',
      '.card.green{ border-color: #2e8b57 !important; background: #f5fbf7 !important; }',
      '.card.green h3 { color: #1a5c30 !important; }',
      '.card.blue { border-color: #3a60c0 !important; background: #f5f7fc !important; }',
      '.card.blue h3 { color: #1a3a7a !important; }',
      '.card.teal { border-color: #2a9d8f !important; background: #f3fbfa !important; }',
      '.card.teal h3 { color: #0f6b72 !important; }',
      '.card.purple { border-color: #7c3aed !important; background: #faf5ff !important; }',
      '.card.purple h3 { color: #5b21b6 !important; }',
      /* force card backgrounds to print */
      '.card, .card.gold, .card.red, .card.green, .card.blue, .card.teal, .card.purple { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }',

      /* ── Alerts ── */
      '.alert {',
      '  border-radius: 7px !important;',
      '  padding: 11px 15px !important;',
      '  margin-bottom: 11px !important;',
      '  font-size: 10pt !important;',
      '  break-inside: avoid !important;',
      '  -webkit-print-color-adjust: exact !important;',
      '  print-color-adjust: exact !important;',
      '}',
      '.alert.yellow, .alert.alert-yellow { background: #fffbf0 !important; border: 1.5px solid #e6b800 !important; color: #5c4000 !important; }',
      '.alert.red,    .alert.alert-red    { background: #fff5f5 !important; border: 1.5px solid #e05c5c !important; color: #7a1a1a !important; }',
      '.alert.teal,   .alert.alert-teal   { background: #f0fafb !important; border: 1.5px solid #2a9d8f !important; color: #0a4f55 !important; }',
      '.alert.green,  .alert.alert-green  { background: #f3fbf5 !important; border: 1.5px solid #2e8b57 !important; color: #155226 !important; }',
      '.alert.blue,   .alert.alert-blue   { background: #f5f7fc !important; border: 1.5px solid #3a60c0 !important; color: #1a3060 !important; }',
      '.alert strong, .alert b { color: inherit !important; }',
      /* Bare .alert (no color modifier class) is the ACNHS-DARK-THEME-v1 notes'
         danger/red callout — give it the same red print treatment as .alert.red,
         placed after the "color: inherit" rule above so it wins the tie. */
      '.alert { background: #fff5f5 !important; border: 1.5px solid #e05c5c !important; color: #7a1a1a !important; }',
      '.alert p, .alert li { color: #7a1a1a !important; }',
      '.alert strong, .alert b { color: #b91c1c !important; }',

      /* ── Generic callout boxes (ACNHS-DARK-THEME-v1 notes: .overview/.tip/.focus-box/
         .tube-card/.position-card/.assessment-box/.tips-section/etc). Matched by class
         suffix pattern so any note-specific box gets a safe light-paper background +
         readable dark text in print, without needing a per-file print override. */
      '.overview, .tip, .nclex-tip, .general-care,',
      '[class*="-box"], [class*="-card"], [class*="-section"], [class*="-panel"] {',
      '  background: #f8f6f2 !important;',
      '  background-image: none !important;',
      '  box-shadow: none !important;',
      '  -webkit-print-color-adjust: exact !important;',
      '  print-color-adjust: exact !important;',
      '}',
      '.overview p, .overview li, .overview strong, .overview h3, .overview h4,',
      '.tip p, .tip li, .tip strong, .tip h3, .tip h4,',
      '.nclex-tip p, .nclex-tip li, .nclex-tip strong,',
      '.general-care p, .general-care li, .general-care strong,',
      '[class*="-box"] p, [class*="-box"] li, [class*="-box"] strong, [class*="-box"] h3, [class*="-box"] h4,',
      '[class*="-card"] p, [class*="-card"] li, [class*="-card"] strong, [class*="-card"] h3, [class*="-card"] h4,',
      '[class*="-section"] p, [class*="-section"] li, [class*="-section"] strong, [class*="-section"] h3,',
      '[class*="-panel"] p, [class*="-panel"] li, [class*="-panel"] strong {',
      '  color: #1a1612 !important;',
      '}',

      /* ── Tables ── */
      /* Apply to both .mini-table and any plain <table> in note content */
      'table, .mini-table {',
      '  width: 100% !important;',
      '  border-collapse: collapse !important;',
      '  margin: 11px 0 !important;',
      '  font-size: 9.5pt !important;',
      '  /* Do NOT set break-inside:avoid on the whole table — large tables must split */',
      '}',
      /* Each row must never split in the middle — keep entire <tr> on one page */
      'tr, .mini-table tr {',
      '  break-inside: avoid !important;',
      '  page-break-inside: avoid !important;',
      '}',
      /* thead repeats on every page so column headers always appear */
      'thead, .mini-table thead {',
      '  display: table-header-group !important;',
      '}',
      'tbody, .mini-table tbody {',
      '  display: table-row-group !important;',
      '}',
      'table th, .mini-table th {',
      '  background: #f4f0e8 !important;',
      '  color: #2a1a00 !important;',
      '  font-weight: 700 !important;',
      '  padding: 7px 11px !important;',
      '  border: 1px solid #ccc0a0 !important;',
      '  text-align: left !important;',
      '}',
      'table td, .mini-table td {',
      '  padding: 6px 11px !important;',
      '  border: 1px solid #d8d0bc !important;',
      '  color: #1a1612 !important;',
      '  vertical-align: top !important;',
      '  background: #ffffff !important;',
      '}',
      'table tr:nth-child(even) td, .mini-table tr:nth-child(even) td { background: #faf8f3 !important; }',

      /* ── Badges ── */
      '.badge {',
      '  border-radius: 5px !important;',
      '  font-size: 8pt !important;',
      '  font-weight: 700 !important;',
      '  padding: 2px 7px !important;',
      '  margin-right: 4px !important;',
      '  background: #f0ece4 !important;',
      '  color: #2a1a00 !important;',
      '  border: 1px solid #ccc0a0 !important;',
      '}',
      '.badge.gold   { background: #fdf7e4 !important; color: #6a4a00 !important; border-color: #c9a84c !important; }',
      '.badge.teal   { background: #e8f9f7 !important; color: #0a5560 !important; border-color: #2a9d8f !important; }',
      '.badge.red    { background: #fdf0f0 !important; color: #7a1a1a !important; border-color: #e05c5c !important; }',
      '.badge.blue   { background: #eef1fc !important; color: #1a3060 !important; border-color: #3a60c0 !important; }',
      '.badge.green  { background: #edf8f1 !important; color: #155226 !important; border-color: #2e8b57 !important; }',
      '.badge.purple { background: #f5eeff !important; color: #4c1d95 !important; border-color: #7c3aed !important; }',

      /* ── Note tag pill ── */
      '.note-tag {',
      '  background: #fdf4e0 !important; color: #7a5010 !important;',
      '  border: 1px solid #c9a84c !important;',
      '  border-radius: 20px !important;',
      '  font-size: 7.5pt !important; font-weight: 700 !important;',
      '  padding: 2px 10px !important;',
      '}',

      /* ── Compare / content grids ── */
      '.compare-grid {',
      '  display: grid !important;',
      '  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)) !important;',
      '  gap: 11px !important;',
      '  margin: 11px 0 !important;',
      '}',

      /* ── Insulin rows (Endocrine notes) ── */
      '.insulin-row {',
      '  border-radius: 8px !important;',
      '  padding: 11px 14px !important;',
      '  margin-bottom: 9px !important;',
      '  background: #fafaf8 !important;',
      '  border: 1.5px solid #d4c9b0 !important;',
      '  break-inside: avoid !important;',
      '}',
      '.insulin-row .i-name { color: #2a1a00 !important; font-weight: 800 !important; font-size: 11pt !important; margin-bottom: 5px !important; }',

      /* ── General typography ── */
      /* h1:not(.doc-header h1) is added by most notes' own dark-theme block with the
         same specificity as a bare h1 here would lose to; matching the selector ties
         the specificity, and this override style tag is appended after the page's own
         styles in the print doc, so the tie resolves in favor of this rule. */
      'h1, h1:not(.doc-header h1) { font-size: 16pt !important; color: #1a2e54 !important; font-weight: 800 !important; margin: 16px 0 7px !important; }',
      'h2 { font-size: 13.5pt !important; color: #1a2e54 !important; font-weight: 700 !important; margin: 14px 0 6px !important; }',
      'h3 { font-size: 11.5pt !important; color: #1a1612 !important; font-weight: 700 !important; margin: 11px 0 5px !important; }',
      'h4, h5, h6 { font-size: 10.5pt !important; color: #1a1612 !important; font-weight: 700 !important; margin: 9px 0 4px !important; }',
      'p { color: #1a1612 !important; margin: 5px 0 !important; }',
      'ul, ol { padding-left: 18px !important; margin: 5px 0 5px 0 !important; }',
      'li { margin-bottom: 3px !important; color: #1a1612 !important; font-size: 10.5pt !important; }',
      'li::marker { color: #8a6318 !important; }',
      'strong, b { color: inherit !important; font-weight: 700 !important; }',
      'em, i { font-style: italic !important; }',
      '[style*="color:var(--teal)"] { color: #0f6b72 !important; }',
      '[style*="color:var(--gold)"] { color: #7a5010 !important; }',
      '[style*="color:var(--red)"]  { color: #8b1c1c !important; }',
      '[style*="color:var(--green)"]{ color: #1a5c30 !important; }',
      '[style*="color:var(--blue)"] { color: #1a3a7a !important; }',
      '[style*="color:var(--yellow)"]{ color: #7a5c10 !important; }',

      /* ── Watermark layer — SVG tiled pattern (only when not admin) ── */
    ].concat(isAdmin ? [] : [
      '.arnoma-wm {',
      '  position: fixed; top:0; left:0; width:100%; height:100%;',
      '  pointer-events: none; z-index: 9999; overflow: hidden;',
      '}',
      '.arnoma-wm svg {',
      '  width: 100%; height: 100%;',
      '}',
    ]).concat([

      /* ── Print cover header ── */
      '.arnoma-cover {',
      '  border: 1.5px solid #c9a84c;',
      '  border-radius: 10px;',
      '  overflow: hidden;',
      '  margin-bottom: 24px;',
      '  page-break-inside: avoid;',
      '  break-after: avoid;',
      '}',
      '.arnoma-cover-band {',
      '  background: #1a2e54;',
      '  border-bottom: 2px solid #c9a84c;',
      '  padding: 10px 18px;',
      '  display: flex;',
      '  align-items: center;',
      '  justify-content: space-between;',
      '  gap: 12px;',
      '}',
      '.arnoma-cover-band-left {',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 10px;',
      '}',
      '.arnoma-cover-seal {',
      '  width: 40px; height: 40px;',
      '  border-radius: 50%;',
      '  object-fit: contain;',
      '  background: #ffffff;',
      '  border: 1.5px solid #c9a84c;',
      '  flex-shrink: 0;',
      '}',
      '.ci-name {',
      '  font-size: 12pt;',
      '  font-weight: 700;',
      '  color: #ffffff;',
      '  letter-spacing: .03em;',
      '  display: block;',
      '}',
      '.ci-sub {',
      '  font-size: 7pt;',
      '  color: #d9c17a;',
      '  letter-spacing: .1em;',
      '  text-transform: uppercase;',
      '  display: block;',
      '  margin-top: 2px;',
      '}',
      '.ci-year {',
      '  font-size: 7.5pt;',
      '  color: #d9c17a;',
      '  letter-spacing: .06em;',
      '  white-space: nowrap;',
      '}',
      '.arnoma-cover-body {',
      '  background: #fffdf7;',
      '  padding: 18px 22px 16px;',
      '}',
      '.cd-category {',
      '  font-size: 7.5pt;',
      '  font-weight: 800;',
      '  letter-spacing: .22em;',
      '  text-transform: uppercase;',
      '  color: #8a6318;',
      '  margin-bottom: 10px;',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 10px;',
      '}',
      '.cd-category::after {',
      '  content: "";',
      '  flex: 1;',
      '  height: 1px;',
      '  background: linear-gradient(to right, #c9a84c 0%, transparent 100%);',
      '}',
      '.cd-title {',
      '  font-family: "Playfair Display", Georgia, "Times New Roman", serif;',
      '  font-size: 22pt;',
      '  font-weight: 800;',
      '  color: #1a2e54;',
      '  line-height: 1.2;',
      '  margin-bottom: 12px;',
      '}',
      '.cd-meta {',
      '  font-size: 8pt;',
      '  color: #6a5a40;',
      '  letter-spacing: .04em;',
      '  display: flex;',
      '  align-items: center;',
      '  gap: 5px;',
      '  flex-wrap: wrap;',
      '}',
      '.cd-sep {',
      '  color: #c9a84c;',
      '  font-weight: 700;',
      '}' ,

      '@media print {',
      '  .arnoma-wm { position: fixed !important; }',
      '  .arnoma-cover { page-break-inside: avoid !important; }',
      '}'
    ]).join('\n') + '\n' + printPageCss({ title: noteTitle, isAdmin: isAdmin, printDate: printDate, logo: logoUrl });

    /* ── 6. Assemble the print document ── */
    var safeTitle  = noteTitle.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var safeStudent = studentName.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var safeCat    = category.replace(/</g, '&lt;').replace(/>/g, '&gt;');

    var __printHtml = (
      '<!DOCTYPE html>\n<html lang="en">\n<head>\n' +
      '<meta charset="UTF-8"/>\n' +
      /* relative image/link paths in the note resolve against the note, not the blob: URL */
      '<base href="' + String(window.location.href).replace(/"/g, '%22') + '"/>\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1.0"/>\n' +
      '<title>' + safeTitle + '</title>\n' +
      linkBlocks +
      styleBlocks +
      '<style id="arnoma-print-override">\n' + printOverride + '\n</style>\n' +
      '</head>\n<body>\n' +

      /* ── Watermark layer (skipped for admin) ── */
      (isAdmin ? '' :
        '<div class="arnoma-wm"><svg id="arnoma-wm-svg" xmlns="http://www.w3.org/2000/svg"><defs>' +
        '<pattern id="wm-pat" x="0" y="0" width="220" height="60" patternUnits="userSpaceOnUse" ' +
        'patternTransform="rotate(-35)">' +
        '<text id="wm-t" x="0" y="40" font-family="Inter, Arial, sans-serif" font-size="9.5" ' +
        'font-weight="700" fill="rgba(0,0,0,0.09)" letter-spacing="0.8"></text>' +
        '</pattern></defs>' +
        '<rect width="100%" height="100%" fill="url(#wm-pat)"/></svg></div>\n'
      ) +

      /* ── Print cover header ── */
      '<div class="arnoma-cover">' +
        '<div class="arnoma-cover-band">' +
          '<div class="arnoma-cover-band-left">' +
            (logoUrl ? '<img class="arnoma-cover-seal" src="' + logoUrl + '" alt="ACNHS Seal" onerror="this.style.display=\'none\'">' : '') +
            '<div>' +
              '<span class="ci-name">Armenian College of Nursing &amp; Health Sciences</span>' +
              '<span class="ci-sub">ARNOMA &nbsp;&middot;&nbsp; NCLEX-RN Study Materials</span>' +
            '</div>' +
          '</div>' +
          '<span class="ci-year">ACNHS &copy; 2026</span>' +
        '</div>' +
        '<div class="arnoma-cover-body">' +
          '<div class="cd-category">' + safeCat + '</div>' +
          '<div class="cd-title">' + safeTitle + '</div>' +
          '<div class="cd-meta">' +
            '<span>' + safeStudent + '</span>' +
            (safeStudent ? '<span class="cd-sep">&middot;</span>' : '') +
            '<span>Study Guide</span>' +
            (isAdmin ? '' : '<span class="cd-sep">&middot;</span><span>' + printDate + '</span>') +
          '</div>' +
        '</div>' +
      '</div>\n' +

      /* ── Actual note content (verbatim DOM, all original classes preserved) ── */
      contentHtml +

      /* ── Scripts: populate watermark, hide leftover chrome, then paginate and print ── */
      '<script>\n' +
      '(function(){\n' +
      '  var wmEl = document.getElementById("wm-t");\n' +
      '  if (wmEl) wmEl.textContent = ' + JSON.stringify(wmText) + ';\n' +
      '  var selectors = [".acnhs-site-nav",".acnhs-doc-hero",".acnhs-print-btn",\n' +
      '    ".note-back",".back-btn","#acnhs-guard-hide",".page-shield"];\n' +
      '  selectors.forEach(function(sel){\n' +
      '    document.querySelectorAll(sel).forEach(function(el){ el.style.display="none"; });\n' +
      '  });\n' +
      '})();\n' +
      '<\/script>\n' +
      printFinishScript({ layout: 'A4' }) +
      '</body></html>'
    );
    var __blob   = new Blob([__printHtml], {type: 'text/html'});
    var __blobUrl = URL.createObjectURL(__blob);
    var pw = window.open(__blobUrl, '_blank', 'width=1020,height=900,scrollbars=yes');
    if (!pw) { URL.revokeObjectURL(__blobUrl); alert('Pop-up blocked. Please allow pop-ups for this site and try again.'); return; }
    setTimeout(function() { URL.revokeObjectURL(__blobUrl); }, 15000);
  };

  /* ─── 7. GUARD REMOVAL — always runs, even before full init ─── */
  /* Ensures the body-hide guard is removed regardless of load order
     or whether note-guard.js loaded successfully.                    */
  function removeGuard() {
    var g = document.getElementById('acnhs-guard-hide');
    if (g) g.parentNode.removeChild(g);
    document.body.style.setProperty('display', 'block', 'important');
    document.body.style.setProperty('visibility', 'visible', 'important');
    document.body.style.setProperty('opacity', '1', 'important');
  }

  /* ─── 8. INIT ────────────────────────────────────────────────── */
  function init() {
    removeGuard();   /* ← first thing: always unlock the page */
    ensureFonts();
    ensureStyles();
    upgradeHeader();
    initColorInvertToggle();
    preloadPrintLogo();

    /* ── Rewire ALL back-navigation links to go to the portal ──
       Covers .back-btn (new files) and .note-back (older files).
       Sets href="#" immediately so Safari never attempts file:// load,
       then navigates to the portal on click.                         */
    var portalUrl = buildPortalUrl();
    document.querySelectorAll('a.back-btn, a.note-back').forEach(function (btn) {
      btn.setAttribute('href', '#');
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        if (window.opener && !window.opener.closed) {
          try { window.opener.focus(); window.close(); return; } catch(e2) {}
        }
        window.location.href = portalUrl;
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* ─── FLOATING MEDIA BUTTON ────────────────────────────────────
   * Fetches this note's video from Supabase using the note's own
   * file path as the key — works regardless of how the note is
   * opened. Falls back to ?videoUrl= param if present.
   * ─────────────────────────────────────────────────────────────*/
  (function () {
    var SUPABASE_URL = 'https://zlvnxvrzotamhpezqedr.supabase.co';
    var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inpsdm54dnJ6b3RhbWhwZXpxZWRyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjI4MTEzMTcsImV4cCI6MjA3ODM4NzMxN30.-IoSqKhDrA9NuG4j3GufIbfmodWqCoppEklE1nTmw38';

    function getNotePath() {
      try {
        var raw = decodeURIComponent(window.location.pathname);
        var idx = raw.indexOf('/Notes/');
        if (idx === -1) return null;
        return raw.slice(idx + 1); // e.g. "Notes/Respiratory System/Hemothorax-and-Pneumothorax.html"
      } catch (e) { return null; }
    }

    function injectMediaUI(videoUrl) {
      if (!videoUrl || document.getElementById('acnhs-media-fab')) return;

      /* Overlay */
      var overlay = document.createElement('div');
      overlay.id = 'acnhs-media-overlay';
      overlay.style.cssText = 'display:none;position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.92);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);align-items:center;justify-content:center;flex-direction:column;gap:14px;padding:16px;box-sizing:border-box;';

      var top = document.createElement('div');
      top.style.cssText = 'width:100%;max-width:860px;display:flex;align-items:center;justify-content:space-between;padding:0 4px;';

      var titleEl = document.createElement('div');
      titleEl.style.cssText = 'font-family:Inter,sans-serif;font-size:15px;font-weight:700;color:rgba(245,240,232,0.88);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:calc(100% - 52px);';
      titleEl.textContent = (document.title || '').replace(/\s*[\u2013\u2014|].*$/, '').trim() || 'Media';

      var closeBtn = document.createElement('button');
      closeBtn.textContent = '\u2715';
      closeBtn.style.cssText = 'width:40px;height:40px;border-radius:50%;background:rgba(239,68,68,0.15);border:1px solid rgba(239,68,68,0.35);color:#ef4444;font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;';

      var iframe = document.createElement('iframe');
      iframe.allow = 'autoplay; encrypted-media';
      iframe.allowFullscreen = true;
      iframe.style.cssText = 'width:100%;height:100%;border:none;';

      function closeOverlay() {
        overlay.style.display = 'none';
        iframe.src = '';
        document.body.style.overflow = '';
      }
      closeBtn.addEventListener('click', closeOverlay);
      overlay.addEventListener('click', function (e) { if (e.target === overlay) closeOverlay(); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && overlay.style.display === 'flex') closeOverlay(); });

      var wrap = document.createElement('div');
      wrap.style.cssText = 'position:relative;width:100%;max-width:860px;aspect-ratio:16/9;background:#000;border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,0.08);box-shadow:0 20px 60px rgba(0,0,0,0.6);';
      wrap.appendChild(iframe);

      /* Cover the Google Drive "open in new tab" icon (top-right corner of iframe) */
      var logoCover = document.createElement('div');
      logoCover.style.cssText = 'position:absolute;top:0;right:0;width:72px;height:64px;z-index:10;cursor:default;pointer-events:all;background:transparent;display:flex;align-items:center;justify-content:center;';
      var logoImg = document.createElement('img');
      logoImg.src = '../images/acnhs-seal.png';
      logoImg.style.cssText = 'width:52px;height:52px;object-fit:contain;opacity:0.92;';
      logoImg.onerror = function () { logoImg.style.display = 'none'; };
      logoCover.appendChild(logoImg);
      wrap.appendChild(logoCover);

      top.appendChild(titleEl);
      top.appendChild(closeBtn);
      overlay.appendChild(top);
      overlay.appendChild(wrap);
      document.body.appendChild(overlay);

      /* Floating button */
      var fab = document.createElement('button');
      fab.id = 'acnhs-media-fab';
      fab.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" style="flex-shrink:0"><circle cx="12" cy="12" r="10" stroke="rgba(147,197,253,0.95)" stroke-width="2"/><path d="M10 8L16 12L10 16V8Z" fill="rgba(147,197,253,0.95)"/></svg>Media';
      fab.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:9999;display:flex;align-items:center;gap:8px;padding:11px 20px;background:rgba(10,20,50,0.88);border:1px solid rgba(96,165,250,0.45);border-radius:50px;color:rgba(147,197,253,0.95);font-family:Inter,sans-serif;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 6px 24px rgba(0,0,0,0.5);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);letter-spacing:0.02em;transition:background 0.18s,border-color 0.18s,box-shadow 0.18s;';
      fab.addEventListener('mouseover', function () { fab.style.background = 'rgba(20,40,90,0.95)'; fab.style.borderColor = 'rgba(96,165,250,0.75)'; fab.style.boxShadow = '0 8px 32px rgba(96,165,250,0.25)'; });
      fab.addEventListener('mouseout',  function () { fab.style.background = 'rgba(10,20,50,0.88)'; fab.style.borderColor = 'rgba(96,165,250,0.45)'; fab.style.boxShadow = '0 6px 24px rgba(0,0,0,0.5)'; });
      fab.addEventListener('click', function () {
        iframe.src = videoUrl;
        overlay.style.display = 'flex';
        document.body.style.overflow = 'hidden';
      });
      document.body.appendChild(fab);
    }

    function fetchAndInject() {
      // 1. URL param (instant, no network — portal still passes it)
      try {
        var paramUrl = new URLSearchParams(window.location.search).get('videoUrl');
        if (paramUrl) { injectMediaUI(paramUrl); return; }
      } catch (e) {}

      // 2. Fetch from Supabase using this note's own path
      var notePath = getNotePath();
      if (!notePath) return;
      var settingKey = 'html_video:' + notePath;
      var apiUrl = SUPABASE_URL + '/rest/v1/portal_settings?setting_key=eq.' + encodeURIComponent(settingKey) + '&select=setting_value&limit=1';

      fetch(apiUrl, {
        headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY }
      })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || !data[0]) return;
        var val = data[0].setting_value;
        var url = (typeof val === 'string') ? val : (val && val.url) ? val.url : null;
        if (url) injectMediaUI(url);
      })
      .catch(function () {});
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fetchAndInject);
    } else {
      fetchAndInject();
    }

    /* ─── PRACTICE LINK ────────────────────────────────────────────
     * If this note is itself a test topic with active practice
     * questions, add a "Practice questions" pill to the hero's meta
     * row that opens the test page with this note's topic preselected
     * (?note=<note_id>).
     * Purely additive: offline, missing tables, or a note without
     * questions simply leave the page exactly as it was.
     * It lives in the hero meta row (a wrapping flex row) rather than
     * the nav bar, which has no spare width; the pill class also gives
     * it the inverted-colour styling and print hiding for free.
     * ─────────────────────────────────────────────────────────────*/
    function addPracticeButton() {
      try {
        var notePath = getNotePath();
        var href = window.location.href;
        var notesIdx = href.search(/\/[Nn]otes\//);
        if (!document.querySelector('.acnhs-doc-hero .acnhs-hero-meta') || !notePath || notesIdx === -1 || document.getElementById('acnhs-practice-btn')) return;

        var testUrl = href.slice(0, notesIdx) + '/Test/test.html';
        var query = 'test_topics?select=note_id,note_catalog!inner(path),test_questions!inner(id)' +
          '&note_catalog.path=eq.' + encodeURIComponent(notePath) +
          '&note_catalog.is_active=eq.true&test_questions.is_active=eq.true&test_questions.limit=1&limit=1';

        var opts = { headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + SUPABASE_ANON_KEY } };
        if (typeof AbortController === 'function') {
          var ctl = new AbortController();
          setTimeout(function () { ctl.abort(); }, 6000);
          opts.signal = ctl.signal;
        }

        fetch(SUPABASE_URL + '/rest/v1/' + query, opts)
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (rows) {
            if (!rows || !rows[0] || !/^[0-9a-f-]{36}$/i.test(rows[0].note_id || '')) return;
            var meta = document.querySelector('.acnhs-doc-hero .acnhs-hero-meta');
            if (!meta || document.getElementById('acnhs-practice-btn')) return;
            var a = document.createElement('a');
            a.id = 'acnhs-practice-btn';
            a.className = 'acnhs-hero-pill';
            a.href = testUrl + '?note=' + encodeURIComponent(rows[0].note_id);
            a.target = '_blank';
            a.rel = 'noopener';
            a.title = 'Practice questions for this note';
            a.style.cssText = 'text-decoration:none;cursor:pointer;color:#d4b56a;border:1px solid rgba(201,168,76,.4);';
            a.innerHTML =
              '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<path d="M9 11l3 3L22 4"/>' +
                '<path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>' +
              '</svg>' +
              'Practice questions';
            meta.appendChild(a);
          })
          .catch(function () {});
      } catch (e) {}
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', addPracticeButton);
    } else {
      addPracticeButton();
    }
  })();

})();
