/* ngn-engine.js
   Next Generation NCLEX (NGN) item engine for test.html: renders, scores and reviews every NGN format.

   A question row with question_format = 'ngn' carries its whole definition in ngn_data (jsonb). The shape of
   ngn_data per type is documented in ngn/validate_ngn.py (the validator is the contract authors write against).

   Types:  bowtie, trend, matrix_mc, matrix_mr, sata, select_n, grouping, dd_cloze, dd_rationale, dd_table,
           dnd_cloze, dnd_rationale, highlight_text, highlight_table
   Unfolding case studies are six ordinary items (any type) linked by case_study_id / case_step; the host
   (test.html) keeps them together and in order.

   Scoring (NCSBN models):
     zero_one    one point per correct response, nothing deducted
     plus_minus  +1 per correct selection, -1 per incorrect selection, never below 0 (max = number of correct answers)
     rationale   linked responses (dyad / triad) earn their point only when every linked response is correct

   Student answers are plain JSON so they survive saved sessions:
     sata / select_n / highlight_*  [ids]            matrix_mc  {rowId: colId}        matrix_mr {rowId: [colIds]}
     grouping {groupId: [ids]}      dd_* / dnd_*  {blankId: optionId}                bowtie {actions:[2], condition, parameters:[2]}

   Public API: NGN.resolve, NGN.score, NGN.isAnswered, NGN.mountEhr, NGN.mount, NGN.reviewNode, NGN.reviewHtml,
               NGN.typeLabel, NGN.methodLabel, NGN.maxPoints, NGN.correctAnswerHtml
*/
(function (global) {
  'use strict';

  var METHOD_LABEL = { zero_one: '0/1 scoring', plus_minus: 'Plus/minus (+/\u2212) scoring', rationale: 'Rationale scoring' };
  var TYPE_LABEL = {
    bowtie: 'Bow-Tie', trend: 'Trend', matrix_mc: 'Matrix Multiple Choice', matrix_mr: 'Matrix Multiple Response',
    sata: 'Select All That Apply', select_n: 'Select N', grouping: 'Multiple Response Grouping',
    dd_cloze: 'Drop-Down Cloze', dd_rationale: 'Drop-Down Rationale', dd_table: 'Drop-Down Table',
    dnd_cloze: 'Drag-and-Drop Cloze', dnd_rationale: 'Drag-and-Drop Rationale',
    highlight_text: 'Highlight Text', highlight_table: 'Highlight Table'
  };
  var DEFAULT_METHOD = {
    bowtie: 'zero_one', matrix_mc: 'zero_one', select_n: 'zero_one', dd_cloze: 'zero_one', dd_table: 'zero_one', dnd_cloze: 'zero_one',
    sata: 'plus_minus', matrix_mr: 'plus_minus', grouping: 'plus_minus', highlight_text: 'plus_minus', highlight_table: 'plus_minus',
    dd_rationale: 'rationale', dnd_rationale: 'rationale'
  };
  var CASE_STEPS = ['Recognize Cues', 'Analyze Cues', 'Prioritize Hypotheses', 'Generate Solutions', 'Take Action', 'Evaluate Outcomes'];
  var BOWTIE_GROUPS = [
    { pool: 'actions', title: 'Actions to Take', short: 'Action' },
    { pool: 'conditions', title: 'Condition Most Likely Experiencing', short: 'Condition' },
    { pool: 'parameters', title: 'Parameters to Monitor', short: 'Parameter' }
  ];

  // ───────────────────────── helpers ─────────────────────────
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i++) put(el, arguments[i]);
    return el;
  }
  function put(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { put(el, x); });
    else if (typeof c === 'string' || typeof c === 'number') el.appendChild(document.createTextNode(String(c)));
    else el.appendChild(c);
  }
  function seedOf(str) {
    var x = 2166136261;
    str = String(str);
    for (var i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); }
    return x >>> 0;
  }
  function rng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Same input always gives the same order, so a restored session shows the choices where the student left them
  function shuffled(arr, seedStr) {
    var a = (arr || []).slice(), r = rng(seedOf(seedStr));
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(r() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function asArr(v) { return Array.isArray(v) ? v.map(String) : []; }
  function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
  function fmt(n) { return String(Math.round(n * 100) / 100); }

  // Trend items wrap an inner response; everything else is its own response
  function resolve(item) {
    if (!item) return null;
    if (item.type !== 'trend') return item;
    var inner = Object.assign({}, item.response || {});
    inner.ehr = item.ehr || inner.ehr;
    inner.instruction = inner.instruction || item.instruction;
    inner._trend = true;
    return inner;
  }
  function methodOf(r) { return r.scoring || DEFAULT_METHOD[r.type] || 'zero_one'; }
  function typeLabel(item) {
    if (!item) return '';
    if (item.type === 'trend') return 'Trend' + (item.response && TYPE_LABEL[item.response.type] ? ' \u00b7 ' + TYPE_LABEL[item.response.type] : '');
    return TYPE_LABEL[item.type] || str(item.type);
  }
  function methodLabel(item) { var r = resolve(item); return r ? METHOD_LABEL[methodOf(r)] : ''; }

  // ───────────────────────── scoring ─────────────────────────
  // Every scorer returns { method, points, max, plus, minus, units[], marks{key:status} }.
  // unit.status: correct (chosen and right) | incorrect (chosen and wrong) | missed (right, not chosen) | neutral (wrong, not chosen)
  function rationaleOf(map, id) { return isObj(map) ? str(map[id]) : ''; }

  function scoreSelection(entries, picked, method) {
    var plus = 0, minus = 0, max = 0, units = [], marks = {};
    entries.forEach(function (e) {
      var sel = picked.indexOf(e.key) >= 0;
      if (e.correct) max++;
      var status = sel ? (e.correct ? 'correct' : 'incorrect') : (e.correct ? 'missed' : 'neutral');
      if (status === 'correct') plus++;
      if (status === 'incorrect') minus++;
      marks[e.key] = status;
      units.push({
        key: e.key, label: e.label, group: e.group, status: status, rationale: e.rationale,
        earned: status === 'correct' ? 1 : (status === 'incorrect' && method === 'plus_minus' ? -1 : 0)
      });
    });
    return { method: method, points: method === 'plus_minus' ? Math.max(0, plus - minus) : plus, max: max, plus: plus, minus: minus, units: units, marks: marks };
  }

  // Blank-based items (cloze, table, drag-and-drop, rationale): one blank = one response
  function blankList(r) {
    return (r.blanks || []).map(function (b) {
      var opts = b.options || [];
      return { id: str(b.id), label: str(b.label || ('Blank ' + b.id)), options: opts, correct: str(b.correct) };
    });
  }
  function scoreBlanks(r, ans, method) {
    ans = isObj(ans) ? ans : {};
    var blanks = blankList(r), units = [], marks = {}, okById = {};
    var poolOf = function (b) { return b.options; };
    blanks.forEach(function (b) {
      var chosen = str(ans[b.id]);
      var ok = chosen !== '' && chosen === b.correct;
      okById[b.id] = ok;
      var status = chosen === '' ? 'missed' : (ok ? 'correct' : 'incorrect');
      marks['blank:' + b.id] = status;
      var chosenOpt = poolOf(b).filter(function (o) { return str(o.id) === chosen; })[0];
      var correctOpt = poolOf(b).filter(function (o) { return str(o.id) === b.correct; })[0];
      units.push({
        key: 'blank:' + b.id, label: b.label, status: status, earned: ok ? 1 : 0,
        mine: chosenOpt ? str(chosenOpt.text) : '', correctText: correctOpt ? str(correctOpt.text) : '',
        sub: poolOf(b).map(function (o) {
          return { id: str(o.id), text: str(o.text), correct: str(o.id) === b.correct, chosen: str(o.id) === chosen, rationale: str(o.rationale) };
        })
      });
    });
    var points, max;
    if (method === 'rationale') {
      var links = (r.links && r.links.length) ? r.links : [blanks.map(function (b) { return b.id; })];
      max = links.length;
      points = 0;
      links.forEach(function (g) {
        var all = g.every(function (id) { return okById[str(id)]; });
        if (all) points++;
        g.forEach(function (id) {
          var u = units.filter(function (x) { return x.key === 'blank:' + id; })[0];
          if (u) { u.linkOk = all; u.linkNo = links.indexOf(g) + 1; }
        });
      });
    } else {
      max = blanks.length;
      points = units.filter(function (u) { return u.status === 'correct'; }).length;
    }
    return { method: method, points: points, max: max, plus: points, minus: 0, units: units, marks: marks };
  }

  function scoreMatrixMC(r, ans) {
    ans = isObj(ans) ? ans : {};
    var cols = r.columns || [], units = [], marks = {}, pts = 0;
    (r.rows || []).forEach(function (row) {
      var chosen = str(ans[row.id]);
      var ok = chosen !== '' && chosen === str(row.correct);
      if (ok) pts++;
      var status = chosen === '' ? 'missed' : (ok ? 'correct' : 'incorrect');
      marks['row:' + row.id] = status;
      cols.forEach(function (c) {
        var cid = str(c.id);
        marks['cell:' + row.id + ':' + cid] = cid === chosen ? (cid === str(row.correct) ? 'correct' : 'incorrect') : (cid === str(row.correct) ? 'missed' : 'neutral');
      });
      var chosenCol = cols.filter(function (c) { return str(c.id) === chosen; })[0];
      var correctCol = cols.filter(function (c) { return str(c.id) === str(row.correct); })[0];
      units.push({
        key: 'row:' + row.id, label: str(row.text), status: status, earned: ok ? 1 : 0, mine: chosenCol ? str(chosenCol.label) : '',
        correctText: correctCol ? str(correctCol.label) : '',
        sub: cols.map(function (c) {
          return { text: str(c.label), correct: str(c.id) === str(row.correct), chosen: str(c.id) === chosen, rationale: rationaleOf(row.rationale, c.id) };
        })
      });
    });
    return { method: 'zero_one', points: pts, max: (r.rows || []).length, plus: pts, minus: 0, units: units, marks: marks };
  }

  function scoreMatrixMR(r, ans) {
    ans = isObj(ans) ? ans : {};
    var entries = [];
    (r.rows || []).forEach(function (row) {
      var want = asArr(row.correct);
      (r.columns || []).forEach(function (c) {
        var cid = str(c.id);
        entries.push({ key: 'cell:' + row.id + ':' + cid, label: str(c.label), group: str(row.text), correct: want.indexOf(cid) >= 0, rationale: rationaleOf(row.rationale, cid) });
      });
    });
    var picked = [];
    Object.keys(ans).forEach(function (rid) { asArr(ans[rid]).forEach(function (cid) { picked.push('cell:' + rid + ':' + cid); }); });
    return scoreSelection(entries, picked, 'plus_minus');
  }

  function scoreGrouping(r, ans) {
    ans = isObj(ans) ? ans : {};
    var entries = [], picked = [];
    (r.groups || []).forEach(function (g) {
      (g.options || []).forEach(function (o) {
        entries.push({ key: 'g:' + g.id + ':' + o.id, label: str(o.text), group: str(g.title), correct: !!o.correct, rationale: str(o.rationale) });
      });
      asArr(ans[g.id]).forEach(function (id) { picked.push('g:' + g.id + ':' + id); });
    });
    return scoreSelection(entries, picked, 'plus_minus');
  }

  function scoreBowtie(r, ans) {
    ans = isObj(ans) ? ans : {};
    var want = r.correct || {}, entries = [], picked = [];
    var wantA = asArr(want.actions), wantP = asArr(want.parameters);
    (r.actions || []).forEach(function (o) { entries.push({ key: 'a:' + o.id, label: str(o.text), group: 'Actions to Take', correct: wantA.indexOf(str(o.id)) >= 0, rationale: rationaleOf(r.rationale, o.id) }); });
    (r.conditions || []).forEach(function (o) { entries.push({ key: 'c:' + o.id, label: str(o.text), group: 'Condition Most Likely Experiencing', correct: str(want.condition) === str(o.id), rationale: rationaleOf(r.rationale, o.id) }); });
    (r.parameters || []).forEach(function (o) { entries.push({ key: 'p:' + o.id, label: str(o.text), group: 'Parameters to Monitor', correct: wantP.indexOf(str(o.id)) >= 0, rationale: rationaleOf(r.rationale, o.id) }); });
    asArr(ans.actions).forEach(function (id) { picked.push('a:' + id); });
    if (str(ans.condition)) picked.push('c:' + ans.condition);
    asArr(ans.parameters).forEach(function (id) { picked.push('p:' + id); });
    return scoreSelection(entries, picked, 'zero_one');
  }

  function scoreOptions(r, ans, method) {
    var picked = asArr(ans).map(function (id) { return 'o:' + id; });
    var want = asArr(r.correct);
    var entries = (r.options || []).map(function (o) {
      return { key: 'o:' + o.id, label: str(o.text), correct: want.indexOf(str(o.id)) >= 0, rationale: rationaleOf(r.rationale, o.id) };
    });
    return scoreSelection(entries, picked, method);
  }

  function highlightParts(r) { return (r.parts || []).filter(function (p) { return isObj(p) && p.id !== undefined; }); }
  function highlightCells(r) {
    var out = [];
    (r.rows || []).forEach(function (row) { row.forEach(function (c) { if (isObj(c) && c.id !== undefined) out.push(c); }); });
    return out;
  }
  function scoreHighlight(r, ans) {
    var cells = r.type === 'highlight_text' ? highlightParts(r) : highlightCells(r);
    var entries = cells.map(function (c) { return { key: 'h:' + c.id, label: str(c.text), correct: !!c.correct, rationale: str(c.rationale) }; });
    return scoreSelection(entries, asArr(ans).map(function (id) { return 'h:' + id; }), 'plus_minus');
  }

  function score(item, ans) {
    var r = resolve(item);
    if (!r) return { method: 'zero_one', points: 0, max: 0, plus: 0, minus: 0, units: [], marks: {} };
    var m = methodOf(r), s;
    switch (r.type) {
      case 'sata': s = scoreOptions(r, ans, 'plus_minus'); break;
      case 'select_n': s = scoreOptions(r, ans, 'zero_one'); break;
      case 'matrix_mc': s = scoreMatrixMC(r, ans); break;
      case 'matrix_mr': s = scoreMatrixMR(r, ans); break;
      case 'grouping': s = scoreGrouping(r, ans); break;
      case 'bowtie': s = scoreBowtie(r, ans); break;
      case 'highlight_text': case 'highlight_table': s = scoreHighlight(r, ans); break;
      case 'dd_cloze': case 'dd_table': s = scoreBlanks(blankSource(r), ans, 'zero_one'); break;
      case 'dd_rationale': s = scoreBlanks(blankSource(r), ans, 'rationale'); break;
      case 'dnd_cloze': s = decorateDnd(r, ans, scoreBlanks(blankSource(r), ans, 'zero_one')); break;
      case 'dnd_rationale': s = decorateDnd(r, ans, scoreBlanks(blankSource(r), ans, 'rationale')); break;
      default: s = { method: m, points: 0, max: 0, plus: 0, minus: 0, units: [], marks: {} };
    }
    s.type = r.type;
    return s;
  }
  // Drag-and-drop: every pool entry is reviewed once (with its rationale) instead of once per blank
  function decorateDnd(r, ans, s) {
    ans = isObj(ans) ? ans : {};
    s.units.forEach(function (u) { delete u.sub; });
    s.poolReview = (r.pool || []).map(function (p) {
      var id = str(p.id);
      return {
        id: id, text: str(p.text), rationale: str(p.rationale),
        correctFor: (r.blanks || []).filter(function (b) { return str(b.correct) === id; }).map(function (b) { return str(b.label || ('Blank ' + b.id)); }),
        chosenIn: (r.blanks || []).filter(function (b) { return str(ans[b.id]) === id; }).map(function (b) { return str(b.label || ('Blank ' + b.id)); })
      };
    });
    return s;
  }
  // Drag-and-drop items keep one shared pool; each blank accepts any pool entry, so every pool entry is an option of every blank
  function blankSource(r) {
    if (r.type !== 'dnd_cloze' && r.type !== 'dnd_rationale') return r;
    var pool = r.pool || [];
    return {
      type: r.type, links: r.links,
      blanks: (r.blanks || []).map(function (b) {
        return { id: b.id, label: b.label, correct: b.correct, options: pool };
      })
    };
  }
  function maxPoints(item) { return score(item, null).max; }

  function isAnswered(item, ans) {
    var r = resolve(item);
    if (!r || ans === null || ans === undefined) return false;
    if (Array.isArray(ans)) return ans.length > 0;
    if (isObj(ans)) {
      if (r.type === 'bowtie') return asArr(ans.actions).length > 0 || str(ans.condition) !== '' || asArr(ans.parameters).length > 0;
      return Object.keys(ans).some(function (k) {
        var v = ans[k];
        return Array.isArray(v) ? v.length > 0 : str(v) !== '';
      });
    }
    return str(ans) !== '';
  }

  // ───────────────────────── EHR (electronic health record) panel ─────────────────────────
  // ehr = { tabs: [ { id, title, isNew?, paragraphs?: [..], columns?: [..], rows?: [[..]], items?: [..] } ] }
  var ehrActive = {}; // remembers the open tab per question while the student moves between steps

  // Health-record temperatures given in Celsius also show Fahrenheit: "37.0 C" -> "37.0 C (98.6 F)" (36-42 C only; readings already followed by a Fahrenheit value are left alone)
  function withF(text, bareHeader) {
    var t = str(text);
    function f(c, unit) { return ' (' + (Math.round((c * 9 / 5 + 32) * 10) / 10).toFixed(1) + unit.replace(/C/, 'F') + ')'; }
    if (bareHeader && /^\s*\d{2}(\.\d)?\s*$/.test(t) && +t >= 34 && +t <= 42) return t.trim() + f(+t, ' F');
    return t.replace(/(^|[^\d.])(3[4-9]|4[0-2])(\.\d)?(\s?°?\s?C)\b(?!\s*\(?\s*\d+(\.\d)?\s*°?\s?F)/g, function (m, pre, a, b, unit) {
      var c = +(a + (b || ''));
      return pre + a + (b || '') + unit + f(c, /°/.test(unit) ? ' °F' : ' F').replace(' °F', '°F');
    });
  }
  function mountEhr(host, item, opts) {
    host.textContent = '';
    var ehr = item && item.ehr;
    if (!ehr || !ehr.tabs || !ehr.tabs.length) { host.style.display = 'none'; return; }
    host.style.display = '';
    var key = str((opts && opts.key) || (item && item.type));
    var tabs = ehr.tabs;
    var firstNew = tabs.filter(function (t) { return t.isNew; })[0];
    var active = ehrActive[key] && tabs.some(function (t) { return t.id === ehrActive[key]; }) ? ehrActive[key] : (firstNew || tabs[0]).id;
    var bar = h('div', { class: 'ngn-ehr-tabs', role: 'tablist' });
    var body = h('div', { class: 'ngn-ehr-body', role: 'tabpanel' });
    function show(id) {
      ehrActive[key] = id; active = id;
      Array.prototype.forEach.call(bar.children, function (b) { var on = b.getAttribute('data-tab') === id; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
      body.textContent = '';
      var t = tabs.filter(function (x) { return x.id === id; })[0];
      if (!t) return;
      if (t.paragraphs) t.paragraphs.forEach(function (p) { body.appendChild(h('p', { class: 'ngn-ehr-p', text: withF(p) })); });
      if (t.items) body.appendChild(h('ul', { class: 'ngn-ehr-list' }, t.items.map(function (x) { return h('li', { text: withF(x) }); })));
      if (t.columns && t.rows) body.appendChild(tableEl(t.columns, t.rows, 'ngn-ehr-table'));
    }
    tabs.forEach(function (t) {
      bar.appendChild(h('button', { type: 'button', class: 'ngn-ehr-tab', role: 'tab', 'data-tab': t.id, onclick: function () { show(t.id); } },
        str(t.title), t.isNew ? h('span', { class: 'ngn-new', text: 'NEW' }) : null));
    });
    host.appendChild(h('div', { class: 'ngn-ehr-head', text: 'Electronic Health Record' }));
    host.appendChild(bar); host.appendChild(body);
    show(active);
  }
  function tableEl(columns, rows, cls) {
    var thead = h('thead', null, h('tr', null, columns.map(function (c) { return h('th', { scope: 'col', text: str(c) }); })));
    var tbody = h('tbody', null, rows.map(function (row) {
      return h('tr', null, row.map(function (c, i) {
        var txt = str(isObj(c) ? c.text : c);
        if (cls === 'ngn-ehr-table' && i > 0) txt = withF(txt, /^temp/i.test(str(columns[i])) && !/F\)?\s*$/.test(str(columns[i])));
        return h(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row', text: txt } : { text: txt });
      }));
    }));
    return h('div', { class: 'ngn-table-wrap' }, h('table', { class: cls }, thead, tbody));
  }

  // ───────────────────────── drag-and-drop board ─────────────────────────
  // Works with mouse, pen and touch (pointer events), by tap-to-select then tap-a-target, and by keyboard.
  // cfg: { chips:{key:{text,pool}}, slots:{id:{el,accept}}, pools:{poolKey:el}, order:{poolKey:[chipKey]},
  //        get(): {slotId:chipKey}, set(v), locked(), markOf(slotId, chipKey) -> status|null, onReject(slotId) }
  function createBoard(cfg) {
    var selected = null; // chip key picked up by a tap, waiting for a target

    function chipEl(key, from) {
      var c = cfg.chips[key];
      var el = h('button', { type: 'button', class: 'ngn-chip', 'data-chip': key, text: c.text });
      if (selected === key) el.classList.add('selected');
      bindChip(el, key, from);
      return el;
    }
    function refresh() {
      var v = cfg.get() || {}, used = {};
      Object.keys(v).forEach(function (s) { if (v[s]) used[v[s]] = true; });
      Object.keys(cfg.slots).forEach(function (id) {
        var s = cfg.slots[id], key = v[id];
        s.el.textContent = '';
        s.el.classList.toggle('filled', !!key);
        s.el.classList.toggle('awaiting', !!selected && !cfg.locked());
        s.el.removeAttribute('data-status');
        if (key && cfg.chips[key]) {
          var ce = chipEl(key, { slot: id });
          s.el.appendChild(ce);
          var st = cfg.locked() && cfg.markOf ? cfg.markOf(id, key) : null;
          if (st) s.el.setAttribute('data-status', st);
        } else {
          if (cfg.locked() && cfg.markOf) { var m = cfg.markOf(id, null); if (m) s.el.setAttribute('data-status', m); }
          s.el.appendChild(h('span', { class: 'ngn-slot-hint', text: s.hint || 'Drop here' }));
        }
      });
      Object.keys(cfg.pools).forEach(function (pk) {
        var el = cfg.pools[pk];
        el.textContent = '';
        (cfg.order[pk] || []).forEach(function (key) {
          if (used[key]) return;
          var ce = chipEl(key, { pool: pk });
          // a right answer left in the pool is outlined green once the question is checked
          if (cfg.locked() && cfg.markOf && cfg.markOf(null, key) === 'missed') ce.setAttribute('data-status', 'missed');
          el.appendChild(ce);
        });
        if (!el.children.length) el.appendChild(h('span', { class: 'ngn-pool-empty', text: 'All answers placed' }));
      });
    }
    function place(key, slotId, from) {
      var s = cfg.slots[slotId], c = cfg.chips[key];
      if (!s || !c) return;
      if (s.accept && c.pool !== s.accept) { if (cfg.onReject) cfg.onReject(slotId); return; }
      var v = Object.assign({}, cfg.get() || {});
      var prior = v[slotId];
      if (from && from.slot) {
        delete v[from.slot];
        if (prior && prior !== key && (!cfg.slots[from.slot].accept || cfg.chips[prior].pool === cfg.slots[from.slot].accept)) v[from.slot] = prior;
      }
      v[slotId] = key;
      selected = null;
      cfg.set(v); refresh();
    }
    function unplace(from) {
      if (!from || !from.slot) return;
      var v = Object.assign({}, cfg.get() || {});
      delete v[from.slot];
      selected = null;
      cfg.set(v); refresh();
    }
    function tap(key, from) {
      if (cfg.locked()) return;
      if (from.slot) {
        if (selected) { place(selected, from.slot, null); return; }
        unplace(from); return;
      }
      selected = selected === key ? null : key;
      refresh();
    }
    function targetAt(x, y) {
      var el = document.elementFromPoint(x, y);
      if (!el) return null;
      var slotEl = el.closest('[data-ngn-slot]');
      if (slotEl) { var id = slotEl.getAttribute('data-ngn-slot'); if (cfg.slots[id] && cfg.slots[id].el === slotEl) return { slot: id }; }
      var poolEl = el.closest('[data-ngn-pool]');
      if (poolEl) { var pk = poolEl.getAttribute('data-ngn-pool'); if (cfg.pools[pk] === poolEl) return { pool: pk }; }
      return null;
    }
    function bindChip(el, key, from) {
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tap(key, from); }
      });
      el.addEventListener('pointerdown', function (e) {
        if (cfg.locked() || (e.button !== undefined && e.button > 0)) return;
        var sx = e.clientX, sy = e.clientY, dragging = false, ghost = null, hot = null, pid = e.pointerId;
        function setHot(t) {
          if (hot) hot.classList.remove('drop-hot');
          hot = null;
          if (t && t.slot) hot = cfg.slots[t.slot].el; else if (t && t.pool) hot = cfg.pools[t.pool];
          if (hot) hot.classList.add('drop-hot');
        }
        var lastX = sx, lastY = sy, raf = 0;
        // Near the top or bottom edge the page (or the scrolling question panel) scrolls, so a far-away target can be reached
        function scrollParent() {
          for (var n = el.parentElement; n && n !== document.body; n = n.parentElement) {
            var oy = getComputedStyle(n).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 4) return n;
          }
          return null;
        }
        function autoScroll() {
          if (!dragging) { raf = 0; return; }
          var sp = scrollParent(), top = sp ? sp.getBoundingClientRect().top : 0, bottom = sp ? sp.getBoundingClientRect().bottom : window.innerHeight;
          var dy = lastY < top + 60 ? -14 : (lastY > bottom - 60 ? 14 : 0);
          if (dy) { if (sp) sp.scrollTop += dy; else window.scrollBy(0, dy); setHot(targetAt(lastX, lastY)); }
          raf = requestAnimationFrame(autoScroll);
        }
        function move(ev) {
          if (ev.pointerId !== pid) return;
          lastX = ev.clientX; lastY = ev.clientY;
          if (!dragging && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) {
            dragging = true;
            raf = requestAnimationFrame(autoScroll);
            ghost = h('div', { class: 'ngn-chip ngn-ghost', text: cfg.chips[key].text });
            document.body.appendChild(ghost);
            el.classList.add('is-dragging');
            document.body.classList.add('ngn-dragging');
          }
          if (dragging) {
            ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px';
            setHot(targetAt(ev.clientX, ev.clientY));
            ev.preventDefault();
          }
        }
        function end(ev) {
          if (ev.pointerId !== pid) return;
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', end);
          document.removeEventListener('pointercancel', end);
          if (raf) cancelAnimationFrame(raf);
          setHot(null);
          document.body.classList.remove('ngn-dragging');
          if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
          el.classList.remove('is-dragging');
          if (!dragging) { if (ev.type === 'pointerup') tap(key, from); return; }
          if (ev.type === 'pointercancel') return;
          var t = targetAt(ev.clientX, ev.clientY);
          if (t && t.slot) place(key, t.slot, from);
          else if (from.slot) unplace(from); // dropped anywhere else: the answer goes back to the pool
          else refresh();
        }
        document.addEventListener('pointermove', move, { passive: false });
        document.addEventListener('pointerup', end);
        document.addEventListener('pointercancel', end);
      });
    }
    // Tapping an empty target puts the picked-up answer there
    Object.keys(cfg.slots).forEach(function (id) {
      var s = cfg.slots[id];
      s.el.setAttribute('data-ngn-slot', id);
      s.el.addEventListener('click', function (e) {
        if (e.target.closest('.ngn-chip')) return;
        if (!cfg.locked() && selected) place(selected, id, null);
      });
    });
    Object.keys(cfg.pools).forEach(function (pk) {
      cfg.pools[pk].setAttribute('data-ngn-pool', pk);
    });
    return { refresh: refresh };
  }

  // ───────────────────────── widgets ─────────────────────────
  // ctx: { r, seed, state:{ans,locked}, commit(ans), marks() }
  function statusOf(ctx, key) { return ctx.state.locked ? (ctx.marks()[key] || null) : null; }
  function setStatus(el, ctx, key) {
    var s = statusOf(ctx, key);
    if (s) el.setAttribute('data-status', s); else el.removeAttribute('data-status');
  }
  function tagFor(status) {
    return status === 'correct' ? '\u2713 Correct' : status === 'incorrect' ? '\u2717 Incorrect' : status === 'missed' ? 'Missed' : '';
  }

  // A selectable answer row, built from the same classes regular questions use (option / option-letter / option-text / option-tag),
  // so size, colours, hover, zoom and light-reading mode come from the page's own question styles.
  function optionRow(key, letter, text) {
    return h('div', { class: 'option', role: 'checkbox', tabindex: '0', 'data-key': key },
      h('span', { class: 'option-letter', text: letter }), h('span', { class: 'option-text', text: str(text) }), h('span', { class: 'option-tag' }));
  }
  function tagInfo(status, method) {
    if (status === 'correct') return ['is-hit', '\u2713 +1'];
    if (status === 'incorrect') return ['is-wrong', method === 'plus_minus' ? '\u2717 \u22121' : '\u2717 0'];
    if (status === 'missed') return ['is-miss', 'Missed \u00b7 0'];
    return null;
  }
  // Selected / checked state of one row
  function paintOption(row, on, ctx, key) {
    var st = ctx.state.locked ? (ctx.marks()[key] || 'neutral') : null;
    row.classList.toggle('selected', on && !ctx.state.locked);
    row.classList.toggle('disabled', !!ctx.state.locked);
    row.classList.toggle('eliminated', !!(ctx.elim && ctx.elim[key]) && !ctx.state.locked);
    ['correct', 'incorrect', 'missed'].forEach(function (c) { row.classList.toggle(c, st === c); });
    row.setAttribute('aria-checked', on ? 'true' : 'false');
    var tag = row.querySelector('.option-tag'), info = st ? tagInfo(st, ctx.method) : null;
    tag.className = 'option-tag' + (info ? ' ' + info[0] : '');
    tag.textContent = info ? info[1] : '';
  }

  // Cross out wrong answers exactly like regular questions: press and hold a row for half a second to scratch it off,
  // hold again to bring it back. A tap on a crossed-out row only removes the cross-out. Saved with the session by the page.
  var HOLD_MS = 500;
  function setElim(ctx, key, on, row) {
    if (on) ctx.elim[key] = true; else delete ctx.elim[key];
    row.classList.toggle('eliminated', on);
    if (ctx.onEliminate) ctx.onEliminate(key, on, Object.keys(ctx.elim));
  }
  function attachCross(row, key, ctx, deselect) {
    var timer = null, sx = 0, sy = 0;
    function cancel() {
      if (timer) { clearTimeout(timer); timer = null; }
      row.classList.remove('holding');
      if (row._lp) setTimeout(function () { row._lp = false; }, 600);
    }
    row.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || ctx.state.locked) return;
      row._lp = false; sx = e.clientX; sy = e.clientY;
      row.classList.add('holding');
      timer = setTimeout(function () {
        timer = null; row.classList.remove('holding'); row._lp = true;
        var on = !ctx.elim[key];
        setElim(ctx, key, on, row);
        if (on && deselect) deselect();
        if (navigator.vibrate) navigator.vibrate(15);
      }, HOLD_MS);
    });
    row.addEventListener('pointermove', function (e) { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (t) { row.addEventListener(t, cancel); });
    row.addEventListener('contextmenu', function (e) { if (timer || row._lp) e.preventDefault(); });
  }
  // Returns true when the click was only a long press or a tap on a crossed-out row (so the answer must not toggle)
  function crossedOutTap(row, key, ctx) {
    if (row._lp) { row._lp = false; return true; }
    if (ctx.elim[key]) { setElim(ctx, key, false, row); return true; }
    return false;
  }

  // sata + select_n
  function widgetOptions(ctx) {
    var r = ctx.r, isN = r.type === 'select_n', n = Number(r.n) || asArr(r.correct).length;
    ctx.method = isN ? 'zero_one' : 'plus_minus';
    var order = shuffled(r.options || [], ctx.seed + ':o');
    var counter = isN ? h('div', { class: 'ngn-counter', 'aria-live': 'polite' }) : null;
    var msg = h('div', { class: 'ngn-msg', role: 'status' });
    var list = h('div', { class: 'ngn-options' });
    var rows = {};
    order.forEach(function (o, i) {
      var row = optionRow('o:' + o.id, String.fromCharCode(65 + i), o.text);
      function toggle() {
        if (ctx.state.locked) return;
        if (crossedOutTap(row, 'o:' + o.id, ctx)) return;
        var cur = asArr(ctx.state.ans), id = str(o.id), at = cur.indexOf(id);
        if (at >= 0) cur.splice(at, 1);
        else {
          if (isN && cur.length >= n) { msg.textContent = 'You can select only ' + n + ' answer' + (n === 1 ? '' : 's') + '. Deselect one to choose another.'; return; }
          cur.push(id);
        }
        msg.textContent = '';
        ctx.commit(cur); refresh();
      }
      row.addEventListener('click', toggle);
      row.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } });
      attachCross(row, 'o:' + o.id, ctx, function () {
        var cur = asArr(ctx.state.ans), at = cur.indexOf(str(o.id));
        if (at >= 0) { cur.splice(at, 1); msg.textContent = ''; ctx.commit(cur); refresh(); }
      });
      rows[o.id] = row; list.appendChild(row);
    });
    function refresh() {
      var cur = asArr(ctx.state.ans);
      order.forEach(function (o) { paintOption(rows[o.id], cur.indexOf(str(o.id)) >= 0, ctx, 'o:' + o.id); });
      if (counter) counter.textContent = 'Selected ' + cur.length + ' of ' + n;
    }
    refresh();
    return { el: h('div', null, counter, list, msg), refresh: refresh };
  }

  // matrix_mc (one per row) + matrix_mr (any number per row)
  function widgetMatrix(ctx) {
    var r = ctx.r, multi = r.type === 'matrix_mr';
    var cols = r.columns || [];
    var cells = {};
    var thead = h('thead', null, h('tr', null, h('th', { class: 'ngn-corner', text: str(r.rowHeader || '') }),
      cols.map(function (c) { return h('th', { scope: 'col', text: str(c.label) }); })));
    var tbody = h('tbody');
    (r.rows || []).forEach(function (row) {
      var tr = h('tr', { 'data-key': 'row:' + row.id }, h('th', { scope: 'row', text: str(row.text) }));
      cols.forEach(function (c) {
        var key = 'cell:' + row.id + ':' + c.id;
        var input = h('input', { type: multi ? 'checkbox' : 'radio', name: 'ngn_' + ctx.seed + '_' + row.id, 'aria-label': str(row.text) + ': ' + str(c.label) });
        var td = h('td', { 'data-key': key }, input);
        td.addEventListener('click', function (e) {
          if (ctx.state.locked) { e.preventDefault(); return; }
          if (e.target !== input) { e.preventDefault(); input.click(); }
        });
        input.addEventListener('change', function () {
          if (ctx.state.locked) return;
          var ans = isObj(ctx.state.ans) ? Object.assign({}, ctx.state.ans) : {};
          if (multi) {
            var cur = asArr(ans[row.id]), at = cur.indexOf(str(c.id));
            if (input.checked && at < 0) cur.push(str(c.id)); else if (!input.checked && at >= 0) cur.splice(at, 1);
            if (cur.length) ans[row.id] = cur; else delete ans[row.id];
          } else ans[row.id] = str(c.id);
          ctx.commit(ans); refresh();
        });
        cells[key] = { td: td, input: input, row: row.id, col: str(c.id) };
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    function refresh() {
      var ans = isObj(ctx.state.ans) ? ctx.state.ans : {};
      Object.keys(cells).forEach(function (k) {
        var c = cells[k];
        var on = multi ? asArr(ans[c.row]).indexOf(c.col) >= 0 : str(ans[c.row]) === c.col;
        c.input.checked = on;
        c.input.disabled = !!ctx.state.locked;
        c.td.classList.toggle('selected', on);
        if (multi) {
          var st = statusOf(ctx, k); if (st && st !== 'neutral') c.td.setAttribute('data-status', st); else c.td.removeAttribute('data-status');
        } else setStatus(c.td, ctx, k);
      });
    }
    refresh();
    var note = h('div', { class: 'ngn-hint', text: multi ? 'Select all that apply in each row.' : 'Select one response in each row.' });
    return { el: h('div', null, note, h('div', { class: 'ngn-table-wrap' }, h('table', { class: 'ngn-matrix' }, thead, tbody))), refresh: refresh };
  }

  function widgetGrouping(ctx) {
    var r = ctx.r, rows = {}, wrap = h('div', { class: 'ngn-groups' });
    ctx.method = 'plus_minus';
    (r.groups || []).forEach(function (g) {
      var box = h('fieldset', { class: 'ngn-group' }, h('legend', { text: str(g.title) }));
      shuffled(g.options || [], ctx.seed + ':g' + g.id).forEach(function (o, i) {
        var key = 'g:' + g.id + ':' + o.id;
        var row = optionRow(key, String.fromCharCode(65 + i), o.text);
        function toggle() {
          if (ctx.state.locked) return;
          if (crossedOutTap(row, key, ctx)) return;
          var ans = isObj(ctx.state.ans) ? Object.assign({}, ctx.state.ans) : {};
          var cur = asArr(ans[g.id]), at = cur.indexOf(str(o.id));
          if (at >= 0) cur.splice(at, 1); else cur.push(str(o.id));
          if (cur.length) ans[g.id] = cur; else delete ans[g.id];
          ctx.commit(ans); refresh();
        }
        row.addEventListener('click', toggle);
        row.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } });
        attachCross(row, key, ctx, function () {
          var ans = isObj(ctx.state.ans) ? Object.assign({}, ctx.state.ans) : {};
          var cur = asArr(ans[g.id]), at = cur.indexOf(str(o.id));
          if (at < 0) return;
          cur.splice(at, 1);
          if (cur.length) ans[g.id] = cur; else delete ans[g.id];
          ctx.commit(ans); refresh();
        });
        rows[key] = { row: row, g: g.id, id: str(o.id) };
        box.appendChild(row);
      });
      wrap.appendChild(box);
    });
    function refresh() {
      var ans = isObj(ctx.state.ans) ? ctx.state.ans : {};
      Object.keys(rows).forEach(function (k) { var x = rows[k]; paintOption(x.row, asArr(ans[x.g]).indexOf(x.id) >= 0, ctx, k); });
    }
    refresh();
    return { el: wrap, refresh: refresh };
  }

  // Embedded <select> for drop-down cloze / rationale / table
  function selectFor(ctx, b, bl) {
    var sel = h('select', { class: 'ngn-select', 'data-key': 'blank:' + b.id, 'aria-label': str(b.label || 'Select an answer') });
    sel.appendChild(h('option', { value: '', text: '[Select]' }));
    shuffled(b.options || [], ctx.seed + ':b' + b.id).forEach(function (o) { sel.appendChild(h('option', { value: str(o.id), text: str(o.text) })); });
    sel.addEventListener('change', function () {
      if (ctx.state.locked) return;
      var ans = isObj(ctx.state.ans) ? Object.assign({}, ctx.state.ans) : {};
      if (sel.value) ans[b.id] = sel.value; else delete ans[b.id];
      ctx.commit(ans); refresh();
    });
    function refresh() {
      var ans = isObj(ctx.state.ans) ? ctx.state.ans : {};
      sel.value = str(ans[b.id]);
      sel.disabled = !!ctx.state.locked;
      setStatus(sel, ctx, 'blank:' + b.id);
    }
    bl.push(refresh); refresh();
    return sel;
  }
  function splitTemplate(tpl) {
    var out = [], re = /\{\{\s*([^}]+?)\s*\}\}/g, last = 0, m;
    tpl = str(tpl);
    while ((m = re.exec(tpl))) { if (m.index > last) out.push(tpl.slice(last, m.index)); out.push({ blank: m[1] }); last = re.lastIndex; }
    if (last < tpl.length) out.push(tpl.slice(last));
    return out;
  }
  function widgetDropdown(ctx) {
    var r = ctx.r, refreshers = [], byId = {};
    (r.blanks || []).forEach(function (b) { byId[str(b.id)] = b; });
    var host = h('div', { class: 'ngn-cloze-wrap' });
    if (r.type === 'dd_table') {
      var thead = h('thead', null, h('tr', null, (r.columns || []).map(function (c) { return h('th', { scope: 'col', text: str(c) }); })));
      var tbody = h('tbody', null, (r.rows || []).map(function (row) {
        return h('tr', null, row.map(function (cell, i) {
          var inner = (isObj(cell) && cell.blank !== undefined && byId[str(cell.blank)]) ? selectFor(ctx, byId[str(cell.blank)], refreshers) : str(isObj(cell) ? cell.text : cell);
          return h(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row' } : null, inner);
        }));
      }));
      host.appendChild(h('div', { class: 'ngn-table-wrap' }, h('table', { class: 'ngn-matrix ngn-ddtable' }, thead, tbody)));
    } else {
      var p = h('p', { class: 'ngn-cloze' });
      splitTemplate(r.template).forEach(function (part) {
        if (typeof part === 'string') p.appendChild(document.createTextNode(part));
        else if (byId[part.blank]) p.appendChild(selectFor(ctx, byId[part.blank], refreshers));
      });
      host.appendChild(p);
    }
    return { el: host, refresh: function () { refreshers.forEach(function (f) { f(); }); } };
  }

  // dnd_cloze + dnd_rationale: sentence with drop targets and a pool that holds more answers than needed
  function widgetDnd(ctx) {
    var r = ctx.r, slots = {}, chips = {}, order = [], hostSlots = [];
    var pool = h('div', { class: 'ngn-pool', 'aria-label': 'Answer choices' });
    shuffled(r.pool || [], ctx.seed + ':pool').forEach(function (o) { chips[str(o.id)] = { text: str(o.text), pool: 'main' }; order.push(str(o.id)); });
    var p = h('p', { class: 'ngn-cloze ngn-dnd-cloze' });
    splitTemplate(r.template).forEach(function (part) {
      if (typeof part === 'string') { p.appendChild(document.createTextNode(part)); return; }
      var slot = h('span', { class: 'ngn-slot', 'data-key': 'blank:' + part.blank, role: 'group', 'aria-label': 'Drop target ' + part.blank });
      slots[part.blank] = { el: slot, hint: 'Drag answer here' };
      hostSlots.push(part.blank);
      p.appendChild(slot);
    });
    var msg = h('div', { class: 'ngn-msg', role: 'status' });
    var board = createBoard({
      chips: chips, slots: slots, pools: { main: pool }, order: { main: order },
      get: function () { return isObj(ctx.state.ans) ? ctx.state.ans : {}; },
      set: function (v) { ctx.commit(v); },
      locked: function () { return ctx.state.locked; },
      markOf: function (slotId) { return ctx.marks()['blank:' + slotId] || null; }
    });
    board.refresh();
    var hint = h('div', { class: 'ngn-hint', text: 'Drag an answer into each blank (or tap an answer, then tap a blank). Drag a placed answer out, or tap it, to remove it. Not every answer is used.' });
    return { el: h('div', null, hint, p, h('div', { class: 'ngn-pool-title', text: 'Answer choices' }), pool, msg), refresh: board.refresh };
  }

  // bowtie: 2 actions | 1 condition | 2 parameters, filled from three separate pools
  function widgetBowtie(ctx) {
    var r = ctx.r, chips = {}, order = { actions: [], conditions: [], parameters: [] };
    ['actions', 'conditions', 'parameters'].forEach(function (pool) {
      shuffled(r[pool] || [], ctx.seed + ':' + pool).forEach(function (o) {
        var k = pool.charAt(0) + ':' + o.id;
        chips[k] = { text: str(o.text), pool: pool }; order[pool].push(k);
      });
    });
    function mk(id, accept, label) { return h('div', { class: 'ngn-slot ngn-bt-slot', 'data-accept': accept, role: 'group', 'aria-label': label }); }
    var slots = {
      a1: { el: mk('a1', 'actions', 'Action 1'), accept: 'actions', hint: 'Action' },
      a2: { el: mk('a2', 'actions', 'Action 2'), accept: 'actions', hint: 'Action' },
      c: { el: mk('c', 'conditions', 'Condition'), accept: 'conditions', hint: 'Condition' },
      p1: { el: mk('p1', 'parameters', 'Parameter 1'), accept: 'parameters', hint: 'Parameter' },
      p2: { el: mk('p2', 'parameters', 'Parameter 2'), accept: 'parameters', hint: 'Parameter' }
    };
    var pools = { actions: h('div', { class: 'ngn-pool' }), conditions: h('div', { class: 'ngn-pool' }), parameters: h('div', { class: 'ngn-pool' }) };
    var msg = h('div', { class: 'ngn-msg', role: 'status' });
    function toValue(ans) {
      var a = isObj(ans) ? ans : {}, v = {}, acts = asArr(a.actions), pars = asArr(a.parameters);
      if (acts[0]) v.a1 = 'a:' + acts[0]; if (acts[1]) v.a2 = 'a:' + acts[1];
      if (str(a.condition)) v.c = 'c:' + a.condition;
      if (pars[0]) v.p1 = 'p:' + pars[0]; if (pars[1]) v.p2 = 'p:' + pars[1];
      return v;
    }
    function fromValue(v) {
      var id = function (k) { return v[k] ? v[k].slice(2) : null; };
      var out = { actions: [id('a1'), id('a2')].filter(Boolean), condition: id('c') || '', parameters: [id('p1'), id('p2')].filter(Boolean) };
      return out;
    }
    var board = createBoard({
      chips: chips, slots: slots, pools: pools, order: order,
      get: function () { return toValue(ctx.state.ans); },
      set: function (v) { ctx.commit(fromValue(v)); },
      locked: function () { return ctx.state.locked; },
      markOf: function (slotId, chipKey) {
        if (chipKey) return ctx.marks()[chipKey] || null;
        return null;
      },
      onReject: function () { msg.textContent = 'That answer belongs to a different part of the bow-tie. Use the matching answer list.'; setTimeout(function () { msg.textContent = ''; }, 2600); }
    });
    board.refresh();
    function col(title, slotEls, cls) { return h('div', { class: 'ngn-bt-col ' + cls }, h('div', { class: 'ngn-bt-title', text: title }), slotEls); }
    var tie = h('div', { class: 'ngn-bowtie' },
      col('Actions to Take', [slots.a1.el, slots.a2.el], 'left'),
      col('Condition Most Likely Experiencing', [slots.c.el], 'mid'),
      col('Parameters to Monitor', [slots.p1.el, slots.p2.el], 'right'));
    var poolsEl = h('div', { class: 'ngn-bt-pools' },
      h('div', { class: 'ngn-bt-pool' }, h('div', { class: 'ngn-pool-title', text: 'Actions to Take (choose 2)' }), pools.actions),
      h('div', { class: 'ngn-bt-pool' }, h('div', { class: 'ngn-pool-title', text: 'Potential Conditions (choose 1)' }), pools.conditions),
      h('div', { class: 'ngn-bt-pool' }, h('div', { class: 'ngn-pool-title', text: 'Parameters to Monitor (choose 2)' }), pools.parameters));
    var hint = h('div', { class: 'ngn-hint', text: 'Drag one answer into each of the five boxes (or tap an answer, then tap a box). Each answer fits only its own part of the bow-tie.' });
    return { el: h('div', null, hint, tie, poolsEl, msg), refresh: board.refresh };
  }

  function widgetHighlight(ctx) {
    var r = ctx.r, isText = r.type === 'highlight_text', els = {};
    function toggleFor(el, id) {
      function t() {
        if (ctx.state.locked) return;
        var cur = asArr(ctx.state.ans), at = cur.indexOf(str(id));
        if (at >= 0) cur.splice(at, 1); else cur.push(str(id));
        ctx.commit(cur); refresh();
      }
      el.addEventListener('click', t);
      el.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); t(); } });
    }
    function sel(text, id) {
      var el = h('span', { class: 'ngn-hl', tabindex: '0', role: 'button', 'aria-pressed': 'false', 'data-key': 'h:' + id, text: str(text) });
      toggleFor(el, id); els[id] = el; return el;
    }
    var out;
    if (isText) {
      out = h('div', { class: 'ngn-doc' });
      (r.parts || []).forEach(function (p) {
        if (typeof p === 'string') out.appendChild(document.createTextNode(p));
        else if (isObj(p) && p.id !== undefined) out.appendChild(sel(p.text, p.id));
        else if (isObj(p)) out.appendChild(document.createTextNode(str(p.text)));
      });
    } else {
      var thead = h('thead', null, h('tr', null, (r.columns || []).map(function (c) { return h('th', { scope: 'col', text: str(c) }); })));
      var tbody = h('tbody', null, (r.rows || []).map(function (row) {
        return h('tr', null, row.map(function (cell, i) {
          if (isObj(cell) && cell.id !== undefined) {
            var td = h('td', { class: 'ngn-hl ngn-hl-cell', tabindex: '0', role: 'button', 'aria-pressed': 'false', 'data-key': 'h:' + cell.id, text: str(cell.text) });
            toggleFor(td, cell.id); els[cell.id] = td; return td;
          }
          return h(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row', text: str(isObj(cell) ? cell.text : cell) } : { text: str(isObj(cell) ? cell.text : cell) });
        }));
      }));
      out = h('div', { class: 'ngn-table-wrap' }, h('table', { class: 'ngn-matrix ngn-hltable' }, thead, tbody));
    }
    function refresh() {
      var cur = asArr(ctx.state.ans);
      Object.keys(els).forEach(function (id) {
        var on = cur.indexOf(str(id)) >= 0;
        els[id].classList.toggle('selected', on);
        els[id].setAttribute('aria-pressed', on ? 'true' : 'false');
        setStatus(els[id], ctx, 'h:' + id);
      });
    }
    refresh();
    var hint = h('div', { class: 'ngn-hint', text: isText ? 'Select text directly in the record. Tap a selected phrase again to remove it.' : 'Select cells directly in the table. Tap a selected cell again to remove it.' });
    return { el: h('div', null, hint, out), refresh: refresh };
  }

  var WIDGETS = {
    sata: widgetOptions, select_n: widgetOptions, matrix_mc: widgetMatrix, matrix_mr: widgetMatrix, grouping: widgetGrouping,
    dd_cloze: widgetDropdown, dd_rationale: widgetDropdown, dd_table: widgetDropdown, dnd_cloze: widgetDnd, dnd_rationale: widgetDnd,
    bowtie: widgetBowtie, highlight_text: widgetHighlight, highlight_table: widgetHighlight
  };

  // Builds the answer area inside `host`. opts: { seed, answer, locked, onChange(answer) }
  // Returns { getAnswer(), lock(), unlock(), setAnswer(a) }
  function mount(host, item, opts) {
    opts = opts || {};
    var r = resolve(item);
    host.textContent = '';
    host.classList.add('ngn-root');
    host.setAttribute('data-ngn-type', r ? r.type : '');
    var make = r && WIDGETS[r.type];
    if (!make) { host.appendChild(h('div', { class: 'ngn-msg is-error', text: 'This question format is not available (' + str(r && r.type) + ').' })); return null; }
    var state = { ans: opts.answer === undefined ? null : opts.answer, locked: !!opts.locked };
    var cachedMarks = null, cachedFor = null;
    var ctx = {
      r: r, seed: str(opts.seed || r.type), state: state,
      elim: {}, onEliminate: opts.onEliminate || null,
      commit: function (a) { state.ans = a; cachedMarks = null; if (opts.onChange) opts.onChange(JSON.parse(JSON.stringify(a))); },
      marks: function () {
        var sig = JSON.stringify(state.ans);
        if (!cachedMarks || cachedFor !== sig) { cachedMarks = score(item, state.ans).marks; cachedFor = sig; }
        return cachedMarks;
      }
    };
    (Array.isArray(opts.eliminated) ? opts.eliminated : []).forEach(function (k) { ctx.elim[String(k)] = true; });
    var w = make(ctx);
    host.classList.toggle('ngn-locked', state.locked);
    host.appendChild(w.el);
    return {
      getAnswer: function () { return state.ans; },
      getEliminated: function () { return Object.keys(ctx.elim); },
      setAnswer: function (a) { state.ans = a; cachedMarks = null; w.refresh(); },
      lock: function () { state.locked = true; cachedMarks = null; host.classList.add('ngn-locked'); w.refresh(); },
      unlock: function () { state.locked = false; cachedMarks = null; host.classList.remove('ngn-locked'); w.refresh(); }
    };
  }

  // The correct answer, in the same JSON shape a student's answer takes (used by the admin preview and self-test)
  function answerKey(item) {
    var r = resolve(item), out;
    if (!r) return null;
    switch (r.type) {
      case 'sata': case 'select_n': return asArr(r.correct);
      case 'highlight_text': return highlightParts(r).filter(function (p) { return p.correct; }).map(function (p) { return str(p.id); });
      case 'highlight_table': return highlightCells(r).filter(function (c) { return c.correct; }).map(function (c) { return str(c.id); });
      case 'matrix_mc': out = {}; (r.rows || []).forEach(function (row) { out[row.id] = str(row.correct); }); return out;
      case 'matrix_mr': out = {}; (r.rows || []).forEach(function (row) { out[row.id] = asArr(row.correct); }); return out;
      case 'grouping': out = {}; (r.groups || []).forEach(function (g) { out[g.id] = (g.options || []).filter(function (o) { return o.correct; }).map(function (o) { return str(o.id); }); }); return out;
      case 'bowtie': return { actions: asArr((r.correct || {}).actions), condition: str((r.correct || {}).condition), parameters: asArr((r.correct || {}).parameters) };
      default: out = {}; (r.blanks || []).forEach(function (b) { out[b.id] = str(b.correct); }); return out;
    }
  }

  // ───────────────────────── feedback / review ─────────────────────────
  function statusMark(st) { return st === 'correct' ? '\u2713' : st === 'incorrect' ? '\u2717' : st === 'missed' ? '\u25cb' : '\u00b7'; }
  function correctSubText(u) { return (u.sub || []).filter(function (x) { return x.correct; }).map(function (x) { return x.text; }).join(' / '); }

  function formulaText(s) {
    if (s.method === 'rationale') return s.points + ' of ' + s.max + ' linked response group' + (s.max === 1 ? '' : 's') + ' fully correct. Every linked part must be right to earn the point; no partial credit inside a group.';
    return s.points + ' of ' + s.max + ' response' + (s.max === 1 ? '' : 's') + ' correct. One point each, nothing deducted for wrong answers.';
  }

  function letterOf(i) { return String.fromCharCode(65 + (i % 26)); }

  // Points panel (points, calculation, scoring method). Which answers were right, missed or wrong is shown
  // in place on the answer widget (green / orange / red), so no separate lists repeat it.
  function pointsPanel(item, s) {
    var cls = s.points >= s.max ? 'is-full' : (s.points > 0 ? 'is-partial' : 'is-zero');
    var calc = [];
    if (s.method === 'plus_minus') {
      calc.push(h('span', { class: 'plus', text: s.plus ? '+' + s.plus : '0' }), ' correct selected \u00a0\u00b7\u00a0 ',
        h('span', { class: 'minus', text: s.minus ? '\u2212' + s.minus : '0' }), ' incorrect selected \u00a0\u00b7\u00a0 ',
        h('span', { class: 'zero', text: String(s.max - s.plus) }), ' missed (0 points) \u00a0=\u00a0 ', h('strong', { text: String(s.points) }),
        s.plus - s.minus < 0 ? h('em', { text: ' (minimum 0)' }) : null);
    } else calc.push(formulaText(s));
    var kids = [
      h('div', { class: 'sata-points-head' },
        h('span', { class: 'sata-points-label', text: 'NCLEX points' }),
        h('span', { class: 'sata-points-value ' + cls }, fmt(s.points), h('small', { text: ' / ' + fmt(s.max) }))),
      h('div', { class: 'sata-points-calc' }, calc),
      h('div', { class: 'sata-points-calc' }, h('strong', { text: 'Scoring method: ' }), METHOD_LABEL[s.method] || s.method)
    ];
    return h('div', { class: 'sata-points' }, kids);
  }

  // status: 'correct' (green), 'missed' (orange: a right answer the student did not give) or 'incorrect' (red)
  function choiceRow(i, text, status, mine, why, keyOnly) {
    var verdict = status === 'correct' ? '\u2713 Correct' : status === 'missed' ? '\u25cb Missed' : '\u2717 Incorrect';
    return h('div', { class: 'fb-opt is-' + status },
      h('div', { class: 'fb-opt-head' },
        h('span', { class: 'fb-opt-letter', text: letterOf(i) }),
        h('span', { class: 'fb-opt-verdict', text: verdict }),
        mine && !keyOnly ? h('span', { class: 'fb-opt-mine', text: 'Your answer' }) : null),
      h('div', { class: 'fb-opt-choice', text: str(text) }),
      why ? h('div', { class: 'fb-opt-why', text: why }) : null);
  }

  // The widgets shuffle their choices with a per-question seed. The review must list them in that same order, so the
  // letters and the position of every rationale match what the student saw on screen (same as regular questions).
  function reviewOrder(r, s, seed) {
    if (!r || seed === undefined || seed === null || seed === '') return;
    seed = str(seed);
    function rankMap(list, sd) {
      var m = {}; shuffled(list || [], sd).forEach(function (o, i) { m[str(o.id)] = i; }); return m;
    }
    function byRank(arr, rankOf) {
      return arr.map(function (x, i) { return { x: x, i: i, k: rankOf(x) }; })
        .sort(function (a, b) { return (a.k - b.k) || (a.i - b.i); }).map(function (e) { return e.x; });
    }
    var type = r.type;
    if (type === 'sata' || type === 'select_n') {
      var ro = rankMap(r.options, seed + ':o');
      s.units = byRank(s.units, function (u) { return ro[u.key.slice(2)]; });
    } else if (type === 'grouping') {
      var gi = {}, gr = {};
      (r.groups || []).forEach(function (g, i) { gi[str(g.id)] = i; gr[str(g.id)] = rankMap(g.options, seed + ':g' + g.id); });
      s.units = byRank(s.units, function (u) {
        var p = u.key.split(':'); // g:<groupId>:<optionId>
        return (gi[p[1]] || 0) * 1000 + (gr[p[1]] ? gr[p[1]][p[2]] : 0);
      });
    } else if (type === 'bowtie') {
      var pools = { a: 'actions', c: 'conditions', p: 'parameters' }, pr = {};
      ['actions', 'conditions', 'parameters'].forEach(function (pool) { pr[pool] = rankMap(r[pool], seed + ':' + pool); });
      s.units = byRank(s.units, function (u) {
        var pool = pools[u.key.charAt(0)];
        return ['actions', 'conditions', 'parameters'].indexOf(pool) * 1000 + (pr[pool][u.key.slice(2)] || 0);
      });
    } else if (type === 'dd_cloze' || type === 'dd_table' || type === 'dd_rationale') {
      var blanks = {}, shown = [];
      (r.blanks || []).forEach(function (b) { blanks[str(b.id)] = rankMap(b.options, seed + ':b' + b.id); });
      // blanks appear in the sentence / table in reading order, which can differ from the order they are listed in the data
      if (type === 'dd_table') {
        (r.rows || []).forEach(function (row) { (row || []).forEach(function (c) { if (isObj(c) && c.blank !== undefined) shown.push(str(c.blank)); }); });
      } else {
        str(r.template).replace(/\{\{\s*([^}\s]+)\s*\}\}/g, function (m, id) { shown.push(str(id)); return m; });
      }
      if (shown.length === s.units.length) s.units = byRank(s.units, function (u) { return shown.indexOf(u.key.replace('blank:', '')); });
      s.units.forEach(function (u) {
        var rm = blanks[u.key.replace('blank:', '')];
        if (u.sub && rm) u.sub = byRank(u.sub, function (o) { return rm[o.id]; });
      });
    } else if (type === 'dnd_cloze' || type === 'dnd_rationale') {
      var rp = rankMap(r.pool, seed + ':pool');
      if (s.poolReview) s.poolReview = byRank(s.poolReview, function (p) { return rp[p.id]; });
    }
  }

  // Score panel (unless keyOnly), then a rationale for every choice, cell and finding, then the key principle
  function reviewNode(item, ans, opts) {
    opts = opts || {};
    var r = resolve(item), s = score(item, ans), keyOnly = !!opts.keyOnly; // keyOnly: answer-key view, no points panel
    reviewOrder(r, s, opts.seed);
    var root = h('div', { class: 'ngn-review ngn-scope' + (keyOnly ? ' is-key' : '') });
    if (!keyOnly) root.appendChild(pointsPanel(item, s));

    var rat = h('div', { class: 'fb-rationale' }, h('div', { class: 'fb-rationale-title', text: 'Rationale' }));
    var lastGroup = null, n = 0;
    // grouping questions show their groups side by side, like the answer area
    var cols = r && r.type === 'grouping' ? h('div', { class: 'fb-cols' }) : null, sink = rat;
    s.units.forEach(function (u) {
      if (u.group && u.group !== lastGroup) {
        var gh = h('div', { class: 'fb-group', text: u.group });
        if (cols) { sink = h('div', { class: 'fb-col' }, gh); cols.appendChild(sink); } else rat.appendChild(gh);
        lastGroup = u.group; n = 0;
      }
      if (s.poolReview) {
        var pst = keyOnly || u.status === 'correct' ? 'correct' : u.status === 'incorrect' ? 'incorrect' : 'missed';
        var head = h('div', { class: 'fb-opt is-' + pst },
          h('div', { class: 'fb-opt-head' },
            h('span', { class: 'fb-opt-letter', text: letterOf(s.units.indexOf(u)) }),
            h('span', { class: 'fb-opt-verdict', text: pst === 'correct' ? '\u2713 Correct' : pst === 'incorrect' ? '\u2717 Incorrect' : '\u25cb Not answered' })),
          h('div', { class: 'fb-opt-choice', text: u.label + ': ' + (keyOnly ? u.correctText : (u.mine || 'no answer placed')) }),
          !keyOnly && u.status !== 'correct' ? h('div', { class: 'fb-opt-why', text: 'Correct answer: ' + u.correctText }) : null);
        rat.appendChild(head);
      } else if (u.sub) {
        var card = h('div', { class: 'fb-card' },
          h('div', { class: 'fb-card-title' }, u.label,
            keyOnly ? null : h('span', { class: 'fb-card-verdict', text: u.status === 'correct' ? '\u2713 Correct' : u.status === 'incorrect' ? '\u2717 Incorrect' : 'Not answered' }),
            u.linkNo && s.method === 'rationale' && !keyOnly ? h('span', { class: 'fb-card-verdict', text: 'Linked group ' + u.linkNo + (u.linkOk ? ' \u00b7 earned' : ' \u00b7 not earned') }) : null));
        u.sub.forEach(function (x, i) { card.appendChild(choiceRow(i, x.text, x.correct ? (x.chosen || keyOnly ? 'correct' : 'missed') : 'incorrect', x.chosen, x.rationale, keyOnly)); });
        rat.appendChild(card);
      } else {
        sink.appendChild(choiceRow(n++, u.label, u.status === 'correct' || (u.status === 'missed' && keyOnly) ? 'correct' : u.status === 'missed' ? 'missed' : 'incorrect', u.status === 'correct' || u.status === 'incorrect', u.rationale, keyOnly));
      }
    });
    if (s.poolReview) {
      rat.appendChild(h('div', { class: 'fb-group', text: 'Every answer choice explained' }));
      s.poolReview.forEach(function (p, i) {
        var good = p.correctFor.length > 0, mine = p.chosenIn.length > 0;
        rat.appendChild(choiceRow(i, p.text + (good ? '  (correct for: ' + p.correctFor.join(', ') + ')' : ''), good ? 'correct' : 'incorrect', mine, p.rationale, keyOnly));
      });
    }
    if (cols) rat.appendChild(cols);
    root.appendChild(rat);
    var overall = (item && item.overall) || (r && r.overall); // a trend item keeps it on the outer object
    if (overall) root.appendChild(h('div', { class: 'fb-key' }, h('b', { text: 'Key principle' }), str(overall)));
    return root;
  }
  function reviewHtml(item, ans, opts) { return reviewNode(item, ans, opts).outerHTML; }

  // The answer key, as a compact list (teacher panel / reveal all)
  function correctAnswerNode(item) {
    var s = score(item, null), root = h('div', { class: 'ngn-key-list ngn-scope' });
    s.units.forEach(function (u) {
      if (u.correctText !== undefined) root.appendChild(h('div', { class: 'ngn-key-row' }, h('b', { text: u.label + ': ' }), u.correctText));
      else if (u.status === 'missed') root.appendChild(h('div', { class: 'ngn-key-row' }, u.group ? h('b', { text: u.group + ': ' }) : null, u.label));
    });
    return root;
  }
  function correctAnswerHtml(item) { return correctAnswerNode(item).outerHTML; }

  // ───────────────────────── styles ─────────────────────────
  var CSS = [
    '.ngn-scope{--n-bg:#1e293b;--n-bg2:#0f172a;--n-border:#334155;--n-text:#e2e8f0;--n-muted:#94a3b8;--n-gold:#c9a84c;--n-sel-bg:rgba(201,168,76,.12);--n-ok:#10b981;--n-ok-bg:rgba(16,185,129,.12);--n-bad:#ef4444;--n-bad-bg:rgba(239,68,68,.12);--n-warn:#f59e0b;--n-warn-bg:rgba(245,158,11,.12);--n-hl:#fde047;--n-hl-text:#1e293b;--n-fs:16.5px;color:var(--n-text);font-size:var(--n-fs)}',
    'body[data-zoom="medium"] .ngn-scope{--n-fs:19px}body[data-zoom="large"] .ngn-scope{--n-fs:22px}',
    'body.invert-read .ngn-scope{--n-bg:#ffffff;--n-bg2:#f1f5f9;--n-border:#94a3b8;--n-text:#0f172a;--n-muted:#475569;--n-gold:#8a6a14;--n-sel-bg:#fdf3d0;--n-ok:#15803d;--n-ok-bg:#dcfce7;--n-bad:#b91c1c;--n-bad-bg:#fee2e2;--n-warn:#b45309;--n-warn-bg:#fef3c7;--n-hl:#fde047;--n-hl-text:#0f172a}',
    /* The Reveal All answer key stays dark even in light-reading mode */
    'body.invert-read #revealAllModal .ngn-scope,body.invert-read #teacherAnswerPanel .ngn-scope{--n-bg:#1e293b;--n-bg2:#0f172a;--n-border:#334155;--n-text:#e2e8f0;--n-muted:#94a3b8;--n-gold:#c9a84c;--n-sel-bg:rgba(201,168,76,.12);--n-ok:#10b981;--n-ok-bg:rgba(16,185,129,.12);--n-bad:#ef4444;--n-bad-bg:rgba(239,68,68,.12);--n-warn:#f59e0b;--n-warn-bg:rgba(245,158,11,.12);--n-hl-text:#1e293b}',
    '.ngn-scope *{box-sizing:border-box}',
    '.ngn-root{margin-bottom:24px}.ngn-root>*{flex-shrink:0}',
    '.ngn-hint{font-size:.82em;color:var(--n-muted);margin:0 0 12px;line-height:1.5}',
    '.ngn-msg{min-height:1.2em;font-size:.85em;color:var(--n-warn);margin-top:8px;font-weight:600}.ngn-msg.is-error{color:var(--n-bad)}',
    '.ngn-counter{display:inline-block;font-size:.8em;font-weight:800;letter-spacing:.04em;color:var(--n-gold);background:var(--n-sel-bg);border:1px solid var(--n-gold);border-radius:999px;padding:3px 12px;margin-bottom:10px}',
    /* option rows (sata, select n, grouping) */
    '.option:focus-visible,.ngn-hl:focus-visible,.ngn-chip:focus-visible,.ngn-select:focus-visible{outline:2px solid var(--n-gold);outline-offset:2px}',
    /* Match the regular question text: size and weight follow the page's text-size setting */
    '.ngn-scope{--n-fs:17.5px;font-weight:500}',
    'body[data-zoom="medium"] .ngn-scope{--n-fs:19.5px}body[data-zoom="large"] .ngn-scope{--n-fs:22px}',
    '.ngn-options .option,.ngn-group .option{width:100%}',
    '.ngn-group .option:last-child{margin-bottom:8px}',
    /* Feedback after Check: the same panels as a regular select-all-that-apply question */
    '.ngn-review .sata-points{margin:2px 0 12px;padding:12px 14px;border-radius:12px;background:rgba(0,0,0,.22);border:1px solid rgba(201,168,76,.3)}',
    '.ngn-review .sata-points-head{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}',
    '.ngn-review .sata-points-label{font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#c9a84c}',
    '.ngn-review .sata-points-value{font-size:22px;font-weight:800;line-height:1.1}.ngn-review .sata-points-value small{font-size:14px;font-weight:600;color:#94a3b8}',
    '.ngn-review .sata-points-value.is-full{color:#34d399}.ngn-review .sata-points-value.is-partial{color:#fbbf24}.ngn-review .sata-points-value.is-zero{color:#f87171}',
    '.ngn-review .sata-points-calc{margin-top:4px;font-size:12.5px;color:#cbd5e1;line-height:1.5;font-weight:400}',
    '.ngn-review .sata-points-calc .plus{color:#34d399;font-weight:700}.ngn-review .sata-points-calc .minus{color:#f87171;font-weight:700}.ngn-review .sata-points-calc .zero{color:#fbbf24;font-weight:700}',
    '.ngn-review .fb-opt.is-missed{border-left-color:#f59e0b;background:rgba(245,158,11,.10)}.ngn-review .fb-opt.is-missed .fb-opt-letter{background:#f59e0b;color:#451a03}.ngn-review .fb-opt.is-missed .fb-opt-verdict{color:#fcd34d}',
    '.ngn-review .fb-rationale{margin-top:12px;display:flex;flex-direction:column;gap:8px}',
    '.ngn-review .fb-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;align-items:start}.ngn-review .fb-col{display:flex;flex-direction:column;gap:8px;min-width:0}.ngn-review .fb-col .fb-group{margin-top:0}',
    '.ngn-review .fb-rationale-title{font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;opacity:.85}',
    '.ngn-review .fb-group{margin-top:8px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#c9a84c}',
    '.ngn-review .fb-opt{padding:10px 12px;border-radius:10px;background:rgba(2,6,23,.30);border:1px solid rgba(148,163,184,.22);border-left:4px solid #f87171}',
    '.ngn-review .fb-opt.is-correct{border-left-color:#34d399;background:rgba(16,185,129,.10)}',
    '.ngn-review .fb-opt-head{display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px;font-weight:800}',
    '.ngn-review .fb-opt-letter{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#ef4444;color:#fff;font-size:12px;font-weight:800;flex-shrink:0}',
    '.ngn-review .fb-opt.is-correct .fb-opt-letter{background:#10b981;color:#052e16}',
    '.ngn-review .fb-opt-verdict{letter-spacing:.04em;text-transform:uppercase;color:#fca5a5}.ngn-review .fb-opt.is-correct .fb-opt-verdict{color:#6ee7b7}',
    '.ngn-review .fb-opt-mine{padding:1px 8px;border-radius:999px;border:1px solid rgba(201,168,76,.55);background:rgba(201,168,76,.14);color:#fde68a;font-size:10.5px;letter-spacing:.04em;text-transform:uppercase}',
    '.ngn-review .fb-opt-choice{margin-top:6px;font-size:13.5px;font-weight:600;line-height:1.5;color:#e2e8f0}',
    '.ngn-review .fb-opt-why{margin-top:4px;font-size:14px;font-weight:400;line-height:1.65;color:#cbd5e1}',
    '.ngn-review .fb-card{padding:10px 12px;border-radius:12px;border:1px solid rgba(148,163,184,.22);background:rgba(2,6,23,.18);display:flex;flex-direction:column;gap:8px}',
    '.ngn-review .fb-card-title{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:14px;font-weight:700;color:#e2e8f0;line-height:1.45}',
    '.ngn-review .fb-card-verdict{margin-left:auto;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#fbbf24}',
    '.ngn-review .fb-key{margin-top:2px;padding:10px 12px;border-radius:10px;background:rgba(201,168,76,.12);border:1px solid rgba(201,168,76,.35);font-size:13.5px;font-weight:400;line-height:1.6;color:#fde68a}',
    '.ngn-review .fb-key b{display:block;margin-bottom:2px;font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#fcd34d}',
    /* Pages that do not carry the test page's question styles (admin preview, question uploader) get the same option look */
    'html.ngn-standalone .ngn-scope .option{--navy-border:#334155;background:#1e293b;border:1.5px solid #334155;border-radius:10px;padding:7px 18px;margin-bottom:6px;cursor:pointer;transition:all .15s;display:flex;align-items:center;gap:14px;position:relative;user-select:none;-webkit-user-select:none}',
    'html.ngn-standalone .ngn-scope .option:hover{background:rgba(201,168,76,.07);border-color:rgba(201,168,76,.45)}',
    'html.ngn-standalone .ngn-scope .option.selected{background:rgba(201,168,76,.1);border-color:#c9a84c;box-shadow:0 4px 16px rgba(201,168,76,.15)}',
    'html.ngn-standalone .ngn-scope .option.correct{background:rgba(16,185,129,.1);border-color:#10b981}html.ngn-standalone .ngn-scope .option.incorrect{background:rgba(239,68,68,.1);border-color:#ef4444}',
    'html.ngn-standalone .ngn-scope .option.missed{background:rgba(245,158,11,.1);border:1.5px dashed #f59e0b}',
    'html.ngn-standalone .ngn-scope .option.holding::before{content:"";position:absolute;inset:0;border-radius:inherit;background:linear-gradient(90deg,rgba(239,68,68,.2),rgba(239,68,68,.06));transform-origin:left center;animation:ngnHold .5s linear forwards;pointer-events:none}@keyframes ngnHold{from{transform:scaleX(0)}to{transform:scaleX(1)}}',
    'html.ngn-standalone .ngn-scope .option.eliminated{background:rgba(2,6,23,.35);border-color:rgba(239,68,68,.32);box-shadow:none}html.ngn-standalone .ngn-scope .option.eliminated .option-text{color:#64748b}html.ngn-standalone .ngn-scope .option.eliminated .option-letter{opacity:.5}',
    'html.ngn-standalone .ngn-scope .option.eliminated::after{content:"";position:absolute;left:8px;right:8px;top:50%;height:2px;margin-top:-1px;border-radius:2px;background:linear-gradient(90deg,rgba(239,68,68,.15),rgba(239,68,68,.9) 6%,rgba(239,68,68,.9) 94%,rgba(239,68,68,.15));pointer-events:none}',
    'html.ngn-standalone .ngn-scope .option.disabled{pointer-events:none;opacity:.7}html.ngn-standalone .ngn-scope .option.disabled.correct,html.ngn-standalone .ngn-scope .option.disabled.incorrect,html.ngn-standalone .ngn-scope .option.disabled.missed{opacity:1}',
    'html.ngn-standalone .ngn-scope .option-letter{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;min-width:28px;border-radius:7px;background:rgba(255,255,255,.05);border:1.5px solid #334155;color:#94a3b8;font-size:13px;font-weight:800;pointer-events:none}',
    'html.ngn-standalone .ngn-scope .option.selected .option-letter{background:rgba(201,168,76,.18);border-color:#c9a84c;color:#d4b56a}html.ngn-standalone .ngn-scope .option.correct .option-letter{background:rgba(16,185,129,.18);border-color:#10b981;color:#34d399}html.ngn-standalone .ngn-scope .option.incorrect .option-letter{background:rgba(239,68,68,.18);border-color:#ef4444;color:#f87171}',
    'html.ngn-standalone .ngn-scope .option-text{flex:1;font-size:17.5px;line-height:1.45;color:#cbd5e1;font-weight:500;pointer-events:none}',
    'html.ngn-standalone .ngn-scope .option-tag{flex-shrink:0;margin-left:auto;padding:3px 9px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap;border:1px solid transparent}',
    'html.ngn-standalone .ngn-scope .option-tag.is-hit{color:#34d399;background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.4)}html.ngn-standalone .ngn-scope .option-tag.is-miss{color:#fbbf24;background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.55)}html.ngn-standalone .ngn-scope .option-tag.is-wrong{color:#f87171;background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.4)}',
    /* Light-reading mode for the NGN feedback (the answer panel is also covered by the page's own rules) */
    'body.invert-read .ngn-review .sata-points{background:rgba(255,255,255,.7);border-color:#a8832a}',
    'body.invert-read .ngn-review .sata-points-label,body.invert-read .ngn-review .sata-points-value small{color:#334155}',
    'body.invert-read .ngn-review .sata-points-calc{color:#0f172a}body.invert-read .ngn-review .sata-points-calc .plus{color:#15803d}body.invert-read .ngn-review .sata-points-calc .minus{color:#b91c1c}body.invert-read .ngn-review .sata-points-calc .zero{color:#92400e}',
    'body.invert-read .ngn-review .sata-points-value.is-full{color:#15803d}body.invert-read .ngn-review .sata-points-value.is-partial{color:#92400e}body.invert-read .ngn-review .sata-points-value.is-zero{color:#b91c1c}',
    'body.invert-read .ngn-review .fb-opt.is-missed{border-left-color:#b45309;background:rgba(254,243,199,.85)}body.invert-read .ngn-review .fb-opt.is-missed .fb-opt-letter{background:#b45309;color:#fff}body.invert-read .ngn-review .fb-opt.is-missed .fb-opt-verdict{color:#78350f}',
    'body.invert-read .ngn-review .fb-opt,body.invert-read .ngn-review .fb-card{background:rgba(255,255,255,.75);border-color:rgba(100,116,139,.35)}',
    'body.invert-read .ngn-review .fb-opt{border-left-color:#b91c1c}body.invert-read .ngn-review .fb-opt.is-correct{border-left-color:#15803d}',
    'body.invert-read .ngn-review .fb-opt-letter{background:#b91c1c;color:#fff}body.invert-read .ngn-review .fb-opt.is-correct .fb-opt-letter{background:#15803d}',
    'body.invert-read .ngn-review .fb-opt-verdict{color:#7f1d1d}body.invert-read .ngn-review .fb-opt.is-correct .fb-opt-verdict{color:#14532d}',
    'body.invert-read .ngn-review .fb-opt-mine{background:#fde68a;border-color:#b45309;color:#451a03}',
    'body.invert-read .ngn-review .fb-opt-choice,body.invert-read .ngn-review .fb-card-title{color:#0f172a}body.invert-read .ngn-review .fb-opt-why{color:#1e293b}body.invert-read .ngn-review .fb-group{color:#6b4e0a}body.invert-read .ngn-review .fb-rationale-title{color:#0f172a}',
    'body.invert-read .ngn-review .fb-key{background:#fef3c7;border-color:#b45309;color:#451a03}body.invert-read .ngn-review .fb-key b{color:#78350f}',
    'body.invert-read #revealAllModal .ngn-select option,body.invert-read #teacherAnswerPanel .ngn-select option{background:#0f172a;color:#e2e8f0}',
    /* Answer-key view (Reveal All / teacher panel): compact rationale so a topic is not tens of thousands of pixels tall */
    '#revealAllModal .ngn-scope,#teacherAnswerPanel .ngn-scope{--n-fs:15px}',
    '.ngn-review.is-key .fb-rationale{margin-top:10px;padding:10px 12px;gap:5px}',
    '.ngn-review.is-key .fb-rationale-title{padding-bottom:5px;margin-bottom:0}',
    '.ngn-review.is-key .fb-opt{padding:6px 10px;border-radius:8px}',
    '.ngn-review.is-key .fb-opt-head{display:inline-flex;vertical-align:middle;gap:6px}',
    '.ngn-review.is-key .fb-opt-letter{width:20px;height:20px;font-size:11px}',
    '.ngn-review.is-key .fb-opt-verdict{font-size:10.5px}',
    '.ngn-review.is-key .fb-opt-choice{display:inline;margin:0 0 0 6px;font-size:13px;vertical-align:middle}',
    '.ngn-review.is-key .fb-opt-why{margin-top:3px;font-size:12.5px;line-height:1.5}',
    '.ngn-review.is-key .fb-card{padding:7px 9px;gap:4px;border-radius:10px}',
    '.ngn-review.is-key .fb-card-title{font-size:13px;line-height:1.35}',
    '.ngn-review.is-key .fb-group{margin-top:2px;font-size:11px}',
    '.ngn-review.is-key .fb-key{padding:7px 10px;font-size:12.5px;line-height:1.5}',
    '.ngn-review.is-key .fb-cols{gap:8px}',
    '#revealAllModal .ngn-review.is-key .fb-rationale,#teacherAnswerPanel .ngn-review.is-key .fb-rationale{margin-top:10px;padding:10px 12px;gap:5px}',
    '#revealAllModal .ngn-review.is-key .fb-opt,#teacherAnswerPanel .ngn-review.is-key .fb-opt{padding:6px 10px}',
    '#revealAllModal .ngn-review.is-key .fb-opt-why,#teacherAnswerPanel .ngn-review.is-key .fb-opt-why{margin-top:3px;font-size:12.5px;line-height:1.5}',
    '#revealAllModal .ngn-review.is-key .fb-opt-letter,#teacherAnswerPanel .ngn-review.is-key .fb-opt-letter{width:20px;height:20px;font-size:11px}',
    '#revealAllModal .ngn-review.is-key .fb-opt-head,#teacherAnswerPanel .ngn-review.is-key .fb-opt-head{display:inline-flex;vertical-align:middle;gap:6px}',
    '#revealAllModal .ngn-review.is-key .fb-key,#teacherAnswerPanel .ngn-review.is-key .fb-key{padding:7px 10px;font-size:12.5px}',
    /* Reveal All and the teacher panel stay dark in light-reading mode, so they keep the dark review colours */
    ['#revealAllModal', '#teacherAnswerPanel'].map(function (m) {
      var o = 'body.invert-read ' + m + ' .ngn-scope .option';
      return o + '{background:#1e293b;border-color:#334155}' +
        o + '.correct{background:rgba(16,185,129,.1);border-color:#10b981}' +
        o + '.incorrect{background:rgba(239,68,68,.1);border-color:#ef4444}' +
        o + '.missed{background:rgba(245,158,11,.1);border-color:#f59e0b}' +
        o + ' .option-letter{background:rgba(255,255,255,.05);border-color:#334155;color:#94a3b8}' +
        o + '.correct .option-letter{background:rgba(16,185,129,.18);border-color:#10b981;color:#34d399}' +
        o + '.incorrect .option-letter{background:rgba(239,68,68,.18);border-color:#ef4444;color:#f87171}' +
        o + '.missed .option-letter{background:rgba(245,158,11,.18);border-color:#f59e0b;color:#fbbf24}' +
        o + ' .option-tag.is-hit{color:#34d399;background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.4)}' +
        o + ' .option-tag.is-miss{color:#fbbf24;background:rgba(245,158,11,.16);border-color:rgba(245,158,11,.55)}' +
        o + ' .option-tag.is-wrong{color:#f87171;background:rgba(239,68,68,.14);border-color:rgba(239,68,68,.4)}';
    }).join(''),
    'body.invert-read #revealAllModal .ngn-scope .option-text,body.invert-read #teacherAnswerPanel .ngn-scope .option-text{color:#cbd5e1}body.invert-read #revealAllModal .ngn-scope .option.selected .option-text,body.invert-read #teacherAnswerPanel .ngn-scope .option.selected .option-text{color:#e2e8f0}body.invert-read #revealAllModal .ngn-scope .option.correct .option-text,body.invert-read #teacherAnswerPanel .ngn-scope .option.correct .option-text{color:#a7f3d0}body.invert-read #revealAllModal .ngn-scope .option.incorrect .option-text,body.invert-read #teacherAnswerPanel .ngn-scope .option.incorrect .option-text{color:#fca5a5}body.invert-read #revealAllModal .ngn-scope .option.missed .option-text,body.invert-read #teacherAnswerPanel .ngn-scope .option.missed .option-text{color:#fde68a}',
    'body.invert-read #revealAllModal .ngn-review .fb-card,body.invert-read #teacherAnswerPanel .ngn-review .fb-card{background:rgba(2,6,23,.18);border-color:rgba(148,163,184,.22)}',
    'body.invert-read #revealAllModal .ngn-review .fb-card-title,body.invert-read #teacherAnswerPanel .ngn-review .fb-card-title,body.invert-read #revealAllModal .ngn-review .fb-opt-choice,body.invert-read #teacherAnswerPanel .ngn-review .fb-opt-choice{color:#e2e8f0}',
    'body.invert-read #revealAllModal .ngn-review .fb-group,body.invert-read #teacherAnswerPanel .ngn-review .fb-group{color:#c9a84c}',
    'body.invert-read #revealAllModal .ngn-review .fb-opt-why,body.invert-read #teacherAnswerPanel .ngn-review .fb-opt-why{color:#cbd5e1}',
    'body.invert-read #teacherAnswerPanel .ngn-review .fb-opt{background:rgba(2,6,23,.30);border-color:rgba(148,163,184,.22);border-left-color:#f87171}body.invert-read #teacherAnswerPanel .ngn-review .fb-opt.is-correct{background:rgba(16,185,129,.10);border-left-color:#34d399}body.invert-read #teacherAnswerPanel .ngn-review .fb-opt-letter{background:#ef4444;color:#fff}body.invert-read #teacherAnswerPanel .ngn-review .fb-opt.is-correct .fb-opt-letter{background:#10b981;color:#052e16}body.invert-read #teacherAnswerPanel .ngn-review .fb-opt-verdict{color:#fca5a5}body.invert-read #teacherAnswerPanel .ngn-review .fb-opt.is-correct .fb-opt-verdict{color:#6ee7b7}',
    'body.invert-read #revealAllModal .ngn-review .fb-key,body.invert-read #teacherAnswerPanel .ngn-review .fb-key{background:rgba(201,168,76,.12);border-color:rgba(201,168,76,.35);color:#fde68a}body.invert-read #revealAllModal .ngn-review .fb-key b,body.invert-read #teacherAnswerPanel .ngn-review .fb-key b{color:#fcd34d}',
    /* The Reveal All answer key stays dark in light-reading mode */
    'body.invert-read #revealAllModal .ngn-review .fb-opt{background:rgba(255,255,255,.045);border-color:rgba(148,163,184,.18);border-left-color:#f87171}body.invert-read #revealAllModal .ngn-review .fb-opt.is-correct{border-left-color:#34d399;background:rgba(16,185,129,.10)}',
    'body.invert-read #revealAllModal .ngn-review .fb-opt-choice,body.invert-read #revealAllModal .ngn-review .fb-card-title{color:#e2e8f0}body.invert-read #revealAllModal .ngn-review .fb-opt-why{color:#cbd5e1}body.invert-read #revealAllModal .ngn-review .fb-opt-verdict{color:#fca5a5}body.invert-read #revealAllModal .ngn-review .fb-opt.is-correct .fb-opt-verdict{color:#6ee7b7}body.invert-read #revealAllModal .ngn-review .fb-opt-letter{background:#ef4444}body.invert-read #revealAllModal .ngn-review .fb-opt.is-correct .fb-opt-letter{background:#10b981}body.invert-read #revealAllModal .ngn-review .fb-group{color:#c9a84c}body.invert-read #revealAllModal .ngn-review .fb-rationale-title{color:#fbbf24}body.invert-read #revealAllModal .ngn-review .fb-key{background:rgba(201,168,76,.12);border-color:rgba(201,168,76,.35);color:#fde68a}body.invert-read #revealAllModal .ngn-review .fb-key b{color:#fcd34d}',
    '.ngn-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;align-items:start}.ngn-group{min-width:0;border:1.5px solid var(--n-border);border-radius:12px;padding:10px 12px 4px;background:var(--n-bg2)}.ngn-group legend{padding:0 8px;font-weight:800;color:var(--n-gold);font-size:.9em;letter-spacing:.04em;text-transform:uppercase}',
    /* statuses after Check */
    '[data-status="correct"].ngn-hl,td[data-status="correct"],.ngn-slot[data-status="correct"]{background:var(--n-ok-bg)!important;border-color:var(--n-ok)!important}',
    '[data-status="incorrect"].ngn-hl,td[data-status="incorrect"],.ngn-slot[data-status="incorrect"]{background:var(--n-bad-bg)!important;border-color:var(--n-bad)!important}',
    '[data-status="missed"].ngn-hl,td[data-status="missed"],.ngn-slot[data-status="missed"]{background:var(--n-warn-bg)!important;border:1.5px dashed var(--n-warn)!important}',
    '.ngn-select[data-status="correct"]{border-color:var(--n-ok)!important;background:var(--n-ok-bg)!important}.ngn-select[data-status="incorrect"]{border-color:var(--n-bad)!important;background:var(--n-bad-bg)!important}.ngn-select[data-status="missed"]{border:1.5px dashed var(--n-warn)!important;background:var(--n-warn-bg)!important}',
    '.ngn-locked .ngn-hl,.ngn-locked .ngn-chip{cursor:default}.ngn-locked .ngn-hint{display:none}',
    /* tables / matrix / highlight table */
    '.ngn-table-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:0 0 12px;border:1.5px solid var(--n-border);border-radius:10px}',
    '.ngn-matrix,.ngn-ehr-table{width:100%;border-collapse:collapse;font-size:.92em;background:var(--n-bg)}',
    '.ngn-matrix th,.ngn-matrix td,.ngn-ehr-table th,.ngn-ehr-table td{padding:9px 12px;border-bottom:1px solid var(--n-border);border-right:1px solid var(--n-border);text-align:left;vertical-align:middle;line-height:1.45}',
    '.ngn-matrix tr>*:last-child,.ngn-ehr-table tr>*:last-child{border-right:0}.ngn-matrix tbody tr:last-child>*,.ngn-ehr-table tbody tr:last-child>*{border-bottom:0}',
    '.ngn-matrix thead th,.ngn-ehr-table thead th{background:var(--n-bg2);color:var(--n-gold);font-size:.8em;letter-spacing:.05em;text-transform:uppercase;font-weight:800;text-align:center}',
    '.ngn-matrix thead th:first-child,.ngn-ehr-table thead th:first-child{text-align:left}',
    '.ngn-matrix tbody th,.ngn-ehr-table tbody th{font-weight:600;color:var(--n-text);min-width:200px;background:var(--n-bg)}',
    '.ngn-matrix td{text-align:center;cursor:pointer;min-width:96px}',
    '.ngn-matrix td input{appearance:none;-webkit-appearance:none;width:22px;height:22px;margin:0;cursor:pointer;vertical-align:middle;border:2px solid var(--n-border);background:transparent;--dot:var(--n-gold)}',
    '.ngn-matrix td input[type=radio]{border-radius:50%}.ngn-matrix td input[type=checkbox]{border-radius:6px}',
    '.ngn-matrix td input[type=radio]:checked{border-color:var(--dot);background:radial-gradient(circle,var(--dot) 0 42%,transparent 46%)}',
    '.ngn-matrix td input[type=checkbox]:checked{border-color:var(--dot);background:var(--dot) url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'white\' stroke-width=\'4\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpolyline points=\'20 6 9 17 4 12\'/%3E%3C/svg%3E") center/76% no-repeat}',
    /* after checking the dot takes the result colour (a disabled native radio could not be coloured and looked washed out) */
    '.ngn-matrix td[data-status="correct"] input{--dot:var(--n-ok);border-color:var(--n-ok)}.ngn-matrix td[data-status="incorrect"] input{--dot:var(--n-bad);border-color:var(--n-bad)}.ngn-matrix td[data-status="missed"] input{border-color:var(--n-warn)}',
    '.ngn-matrix td.selected{background:var(--n-sel-bg)}',
    /* Light-reading mode: a clearly visible selected cell (stronger fill and outline) and strong result colours after checking */
    'body.invert-read .ngn-matrix td.selected{background:#fde68a;box-shadow:inset 0 0 0 2px #a8832a}',
    'body.invert-read .ngn-matrix td:not(.selected):hover{background:#fdf6dc}',
    'body.invert-read .ngn-matrix td[data-status="correct"]{background:#bbf7d0!important;box-shadow:inset 0 0 0 2px #15803d}',
    'body.invert-read .ngn-matrix td[data-status="incorrect"]{background:#fecaca!important;box-shadow:inset 0 0 0 2px #b91c1c}',
    'body.invert-read .ngn-matrix td[data-status="missed"]{background:#fde68a!important;box-shadow:none;outline:2px dashed #b45309;outline-offset:-3px}',
    'body.invert-read #revealAllModal .ngn-matrix td.selected,body.invert-read #teacherAnswerPanel .ngn-matrix td.selected{background:var(--n-sel-bg);box-shadow:none}',
    'body.invert-read #revealAllModal .ngn-matrix td:not(.selected):hover,body.invert-read #teacherAnswerPanel .ngn-matrix td:not(.selected):hover{background:transparent}',
    'body.invert-read #revealAllModal .ngn-matrix td[data-status="correct"],body.invert-read #teacherAnswerPanel .ngn-matrix td[data-status="correct"]{background:var(--n-ok-bg)!important;box-shadow:none}',
    'body.invert-read #revealAllModal .ngn-matrix td[data-status="incorrect"],body.invert-read #teacherAnswerPanel .ngn-matrix td[data-status="incorrect"]{background:var(--n-bad-bg)!important;box-shadow:none}',
    'body.invert-read #revealAllModal .ngn-matrix td[data-status="missed"],body.invert-read #teacherAnswerPanel .ngn-matrix td[data-status="missed"]{background:var(--n-warn-bg)!important;outline:none}',
    '.ngn-ddtable td,.ngn-ddtable th{text-align:left;cursor:default}',
    '.ngn-hltable td{text-align:center}',
    '.ngn-hl{cursor:pointer;border-radius:4px;transition:background .1s;-webkit-tap-highlight-color:transparent}',
    'span.ngn-hl{padding:1px 2px;border-bottom:2px dotted var(--n-gold);background:rgba(201,168,76,.10)}',
    '.ngn-hl-cell{border:0}.ngn-hltable td.ngn-hl-cell{border-bottom:1px solid var(--n-border)}',
    '.ngn-hl.selected{background:var(--n-hl)!important;color:var(--n-hl-text);box-shadow:0 0 0 2px #eab308;border-bottom-color:transparent}',
    /* After checking: right = green, wrong = red, a right answer that was not selected = green dashed outline. These come after .selected so they win. */
    '.ngn-hl[data-status="correct"]{background:var(--n-ok-bg)!important;color:var(--n-text);box-shadow:inset 0 0 0 2px var(--n-ok);border-bottom-color:var(--n-ok)}',
    '.ngn-hl[data-status="incorrect"]{background:var(--n-bad-bg)!important;color:var(--n-text);box-shadow:inset 0 0 0 2px var(--n-bad);border-bottom-color:var(--n-bad)}',
    '.ngn-hl[data-status="missed"]{background:var(--n-warn-bg)!important;color:var(--n-text);box-shadow:none;outline:2px dashed var(--n-warn);outline-offset:-2px;border:0!important}',
    'span.ngn-hl[data-status="correct"]::before,span.ngn-hl[data-status="incorrect"]::before{font-weight:800;margin-right:4px}',
    'span.ngn-hl[data-status="correct"]::before{content:"\u2713";color:var(--n-ok)}span.ngn-hl[data-status="incorrect"]::before{content:"\u2717";color:var(--n-bad)}',
    '.ngn-chip[data-status="missed"]{background:var(--n-ok-bg)!important;border-color:var(--n-ok)!important;box-shadow:0 0 0 1px var(--n-ok)}',
    '.ngn-doc{white-space:pre-wrap;line-height:2;background:var(--n-bg);border:1.5px solid var(--n-border);border-radius:12px;padding:16px 18px;margin-bottom:12px}',
    /* cloze + drop-down */
    '.ngn-cloze{line-height:2.4;font-size:1.05em;background:var(--n-bg);border:1.5px solid var(--n-border);border-radius:12px;padding:14px 18px;margin:0 0 12px}',
    '.ngn-select{font:inherit;font-size:.95em;max-width:100%;padding:6px 30px 6px 10px;margin:0 4px;border-radius:10px;border:1.5px solid var(--n-border);background-color:var(--n-bg);color:var(--n-text);cursor:pointer;font-weight:500}',
    '.ngn-select option{background:#0f172a;color:#e2e8f0}body.invert-read .ngn-select option{background:#fff;color:#0f172a}',
    /* drag and drop */
    '.ngn-slot{display:inline-flex;align-items:center;justify-content:center;min-width:170px;min-height:44px;margin:2px 4px;padding:3px 6px;border:2px dashed var(--n-gold);border-radius:10px;background:var(--n-bg2);vertical-align:middle;transition:background .12s,border-color .12s}',
    '.ngn-slot.filled{border-style:solid}.ngn-slot.awaiting{box-shadow:0 0 0 3px rgba(201,168,76,.35)}.ngn-slot.drop-hot,.ngn-pool.drop-hot{background:var(--n-sel-bg);border-color:var(--n-gold);box-shadow:0 0 0 3px rgba(201,168,76,.5)}',
    '.ngn-slot-hint{color:var(--n-muted);font-size:.78em;font-style:italic;padding:0 6px}',
    '.ngn-pool{display:flex;flex-wrap:wrap;gap:8px;min-height:56px;padding:10px;border:1.5px solid var(--n-border);border-radius:12px;background:var(--n-bg2)}',
    '.ngn-pool-title{font-size:.74em;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--n-gold);margin:14px 0 6px}',
    '.ngn-pool-empty{color:var(--n-muted);font-size:.8em;font-style:italic;align-self:center}',
    '.ngn-chip{font:inherit;font-size:.92em;font-weight:600;line-height:1.35;text-align:left;color:var(--n-text);background:var(--n-bg);border:1.5px solid var(--n-border);border-radius:10px;padding:7px 14px;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;max-width:100%}',
    '@media (hover:hover) and (pointer:fine){.ngn-chip:hover{background:rgba(201,168,76,.07);border-color:rgba(201,168,76,.45)}}',
    '.ngn-chip.selected{background:var(--n-sel-bg);border-color:var(--n-gold);color:var(--n-text)}.ngn-chip.is-dragging{opacity:.35}',
    '.ngn-slot .ngn-chip{border-color:transparent;background:transparent;cursor:pointer;text-align:center}',
    '.ngn-ghost{position:fixed;z-index:100000;pointer-events:none;transform:translate(-50%,-50%);box-shadow:0 8px 24px rgba(0,0,0,.45);background:#c9a84c;color:#0f172a;max-width:260px;opacity:.95}',
    'body.ngn-dragging{cursor:grabbing;user-select:none;-webkit-user-select:none}',
    /* bow-tie */
    '.ngn-bowtie{display:grid;grid-template-columns:1fr 1.15fr 1fr;gap:0;align-items:stretch;margin-bottom:18px}',
    '.ngn-bt-col{display:flex;flex-direction:column;justify-content:center;gap:10px;padding:14px;background:var(--n-bg);border:1.5px solid var(--n-border);position:relative}',
    '.ngn-bt-col.left{border-radius:14px 0 0 14px;border-right:0}.ngn-bt-col.right{border-radius:0 14px 14px 0;border-left:0}.ngn-bt-col.mid{background:var(--n-sel-bg);border-color:var(--n-gold);border-radius:14px;z-index:1;margin:-6px 0}.ngn-locked .ngn-bt-col.mid{background:var(--n-bg);border-color:var(--n-border)}',
    '.ngn-bt-col.left::after,.ngn-bt-col.right::before{content:"";position:absolute;top:50%;width:0;height:0;border-top:14px solid transparent;border-bottom:14px solid transparent;transform:translateY(-50%)}',
    '.ngn-bt-col.left::after{right:-1px;border-left:16px solid var(--n-gold)}.ngn-bt-col.right::before{left:-1px;border-right:16px solid var(--n-gold)}',
    '.ngn-bt-title{font-size:.74em;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--n-gold);text-align:center}',
    '.ngn-bt-slot{display:flex;width:100%;min-width:0;margin:0}',
    '.ngn-bt-slot .ngn-chip{width:100%}',
    '.ngn-bt-pools{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}',
    '@media (max-width:820px){.ngn-bowtie{grid-template-columns:1fr}.ngn-bt-col.left,.ngn-bt-col.right,.ngn-bt-col.mid{border-radius:14px;border:1.5px solid var(--n-border);margin:0 0 8px}.ngn-bt-col.mid{border-color:var(--n-gold)}.ngn-bt-col.left::after,.ngn-bt-col.right::before{display:none}.ngn-bt-pools{grid-template-columns:1fr}.ngn-slot{min-width:120px}}',
    /* EHR */
    '.ngn-ehr{margin:0 0 22px;border:1.5px solid var(--n-border);border-radius:12px;overflow:hidden;background:var(--n-bg);flex:0 0 auto}',
    '.ngn-ehr-head{background:var(--n-bg2);color:var(--n-gold);font-size:.72em;font-weight:800;letter-spacing:.14em;text-transform:uppercase;padding:9px 14px;border-bottom:1px solid var(--n-border)}',
    '.ngn-ehr-tabs{display:flex;gap:2px;overflow-x:auto;background:var(--n-bg2);border-bottom:1px solid var(--n-border);padding:0 8px;-webkit-overflow-scrolling:touch}',
    '.ngn-ehr-tab{font:inherit;font-size:.82em;font-weight:700;color:var(--n-muted);background:transparent;border:0;border-bottom:3px solid transparent;padding:10px 14px;cursor:pointer;white-space:nowrap}',
    '.ngn-ehr-tab.active{color:var(--n-gold);border-bottom-color:var(--n-gold)}.ngn-ehr-tab:focus-visible{outline:2px solid var(--n-gold);outline-offset:-2px}',
    '.ngn-new{margin-left:7px;font-size:.62em;font-weight:900;letter-spacing:.08em;color:#0f172a;background:var(--n-gold);border-radius:999px;padding:2px 7px;vertical-align:middle}body.invert-read .ngn-new{color:#fff}body.invert-read #revealAllModal .ngn-new,body.invert-read #teacherAnswerPanel .ngn-new{color:#0f172a}',
    '.ngn-ehr-body{padding:14px 16px;max-height:420px;overflow:auto}.ngn-ehr-p{line-height:1.65;margin:0 0 10px}.ngn-ehr-p:last-child{margin-bottom:0}',
    '.ngn-ehr-list{margin:0;padding-left:20px;line-height:1.65}.ngn-ehr-body .ngn-table-wrap{margin:0}',
    /* review */
    '.ngn-review{margin-top:10px;text-align:left;font-weight:400}',
    '.ngn-key{margin-top:12px;padding:10px 14px;border-left:4px solid var(--n-gold);background:var(--n-sel-bg);border-radius:0 8px 8px 0;font-size:.92em;line-height:1.6}.ngn-key b{display:block;color:var(--n-gold);font-size:.78em;letter-spacing:.08em;text-transform:uppercase;margin-bottom:3px}',
    '.ngn-key-list .ngn-key-row{margin:3px 0;line-height:1.5}',
    '.ngn-step-banner{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 14px;padding:9px 14px;border:1.5px solid var(--n-gold);border-radius:10px;background:var(--n-sel-bg)}',
    '.ngn-step-banner .ngn-step-case{font-weight:800;color:var(--n-gold);letter-spacing:.05em;text-transform:uppercase;font-size:.78em}.ngn-step-banner .ngn-step-name{font-weight:700}',
    '.ngn-step-dots{display:flex;gap:5px;margin-left:auto}.ngn-step-dots i{width:10px;height:10px;border-radius:50%;border:1.5px solid var(--n-gold);display:inline-block}.ngn-step-dots i.done{background:var(--n-gold)}.ngn-step-dots i.now{background:var(--n-gold);box-shadow:0 0 0 3px rgba(201,168,76,.35)}',
    '.ngn-instruction{font-weight:700;color:var(--n-gold);font-size:.9em;margin:0 0 10px}'
  ].join('\n').replace(/body\.invert-read #teacherAnswerPanel ([^,{]*)/g, 'body.invert-read #teacherAnswerPanel $1,body.invert-read #inboxQuestionModal $1');

  function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('ngn-engine-css')) return;
    var st = document.createElement('style');
    st.id = 'ngn-engine-css';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }
  injectCss();

  // Sets the scope class on the EHR host so it picks up the theme variables
  var origMountEhr = mountEhr;
  function mountEhrScoped(host, item, opts) {
    host.classList.add('ngn-ehr', 'ngn-scope');
    origMountEhr(host, resolve(item) || item, opts);
  }
  function mountScoped(host, item, opts) {
    document.documentElement.classList.toggle('ngn-standalone', !document.getElementById('testContainer'));
    host.classList.add('ngn-scope');
    return mount(host, item, opts);
  }

  global.NGN = {
    TYPES: Object.keys(TYPE_LABEL), CASE_STEPS: CASE_STEPS, METHOD_LABEL: METHOD_LABEL, TYPE_LABEL: TYPE_LABEL,
    resolve: resolve, score: score, answerKey: answerKey, isAnswered: isAnswered, maxPoints: maxPoints,
    typeLabel: typeLabel, methodLabel: methodLabel,
    mount: mountScoped, mountEhr: mountEhrScoped,
    reviewNode: reviewNode, reviewHtml: reviewHtml, correctAnswerNode: correctAnswerNode, correctAnswerHtml: correctAnswerHtml,
    shuffled: shuffled
  };
})(typeof window !== 'undefined' ? window : this);
