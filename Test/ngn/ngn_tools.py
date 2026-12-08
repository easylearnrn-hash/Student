#!/usr/bin/env python3
"""NGN content tooling: validate topic files, build the INSERT SQL, report coverage.

  python3 ngn_tools.py note <Notes/.../X.html>          (print the readable text of a note)
  python3 ngn_tools.py validate [files or dirs ...]
  python3 ngn_tools.py build-sql <files or dirs> --out ../INSERT-NGN-<subject>.sql
  python3 ngn_tools.py coverage [<topics dir>] [--refresh]

Everything an author needs is in this docstring: it is the contract between the topic files and js/ngn-engine.js.

TOPIC FILE  (ngn/topics/<subject-slug>/<topic-slug>.json), written ONLY from the topic's note
  { "topic_id": "<test_topics.id>", "topic": "...", "subject": "...", "note_path": "Notes/.../X.html",
    "case_study": { "title": "...", "steps": [ item x6 ] },      # six unfolding steps, step 1..6
    "items":      [ item x14 ] }                                  # exactly one of each of the 14 standalone types

ITEM (common)
  key          unique within the topic ("bowtie", "trend", "case-1" ...)
  type         bowtie trend matrix_mc matrix_mr sata select_n grouping dd_cloze dd_rationale dd_table
               dnd_cloze dnd_rationale highlight_text highlight_table
  stem         the question shown above the widget (clinical context + exactly what to do)
  sources      [ verbatim quotes (>= 14 chars) copied from the note that support the answer key ]   REQUIRED, checked
  overall      closing "key principle" for the rationale (>= 60 chars)
  ehr          optional {tabs:[{id,title,isNew?, paragraphs:[..] | items:[..] | columns:[..]+rows:[[..]]}]}
               REQUIRED for case steps (tabs only accumulate: step n keeps every tab of step n-1) and for trend
  case steps also carry   step (1..6)   and the NCJMM step is implied: Recognize Cues, Analyze Cues,
               Prioritize Hypotheses, Generate Solutions, Take Action, Evaluate Outcomes

TYPE BODIES  (every rationale entry explains WHY, in clinical terms, and must be >= 50 chars)
  sata / select_n   options:[{id,text}] 5-8   correct:[ids]  (select_n also n, 2-5)   rationale:{optionId: text}
  matrix_mc         columns:[{id,label}] 2-4  rows:[{id,text,correct:colId, rationale:{colId:text}}] 3-8 (EVERY cell explained)
  matrix_mr         columns:[{id,label}] 3-5  rows:[{id,text,correct:[colIds], rationale:{colId:text}}] 3-6
  grouping          groups:[{id,title,options:[{id,text,correct:bool,rationale}]}] 2-4 groups, 3-6 options each
  bowtie            actions:[5] conditions:[4] parameters:[5] (each {id,text}; ids unique across the three lists)
                    correct:{actions:[2],condition:id,parameters:[2]}   rationale:{optionId:text} for all 14 options
  dd_cloze          template:"... {{1}} ... {{2}} ..."  blanks:[{id,label,correct,options:[{id,text,rationale}]}] 2-4 blanks
  dd_rationale      same, 2 blanks (dyad) or 3 (triad); optional links:[[blankIds]] (default: all blanks form one group)
  dd_table          columns:[..] rows:[[cell,...]] cell = text | {blank:id}; blanks as above (>= 3)
  dnd_cloze         template + blanks:[{id,label,correct:poolId}] + pool:[{id,text,rationale}] (pool >= blanks + 2)
  dnd_rationale     same, 2 or 3 blanks
  highlight_text    parts:["plain text", {id,text,correct,rationale}, ...]   >= 6 selectable, >= 2 correct, >= 2 not correct
  highlight_table   columns:[..] rows:[[cell,...]] first column = plain row label (text); EVERY other cell = {id,text,correct,rationale}
                    (no plain cells after the first column: a plain cell that supports the answer could never be clicked)  (same minimums)
  trend             ehr (with a timeline table of >= 3 time points)  response:{type: one of matrix_mc matrix_mr select_n sata
                    dd_cloze dd_table, + that type's body}
  Scoring is implied (bowtie/matrix_mc/select_n/dd_cloze/dd_table/dnd_cloze 0/1; sata/matrix_mr/grouping/highlight +/-;
  dd_rationale/dnd_rationale rationale). An item may set "scoring" only to zero_one | plus_minus | rationale.
"""
import argparse
import glob
import html
import json
import os
import re
import sys
from html.parser import HTMLParser

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))  # repo root: TEST/ngn -> TEST -> root

STANDALONE = ['bowtie', 'trend', 'matrix_mc', 'matrix_mr', 'sata', 'select_n', 'grouping', 'dd_cloze', 'dd_rationale',
              'dd_table', 'dnd_cloze', 'dnd_rationale', 'highlight_text', 'highlight_table']
TREND_INNER = ['matrix_mc', 'matrix_mr', 'select_n', 'sata', 'dd_cloze', 'dd_table']
CASE_STEPS = ['Recognize Cues', 'Analyze Cues', 'Prioritize Hypotheses', 'Generate Solutions', 'Take Action', 'Evaluate Outcomes']
DEFAULT_METHOD = {'bowtie': 'zero_one', 'matrix_mc': 'zero_one', 'select_n': 'zero_one', 'dd_cloze': 'zero_one', 'dd_table': 'zero_one',
                  'dnd_cloze': 'zero_one', 'sata': 'plus_minus', 'matrix_mr': 'plus_minus', 'grouping': 'plus_minus',
                  'highlight_text': 'plus_minus', 'highlight_table': 'plus_minus', 'dd_rationale': 'rationale', 'dnd_rationale': 'rationale'}
GENERIC = re.compile(r'(this is incorrect\b|is incorrect because it is not|not indicated\.?$|this is not correct\.?$|is not the best answer\.?$|this option is wrong)', re.I)
BANNED_OPTION = re.compile(r'^(all|none) of the above$', re.I)
MIN_WHY = 50


# ───────────────────────── note text ─────────────────────────
INLINE = {'strong', 'b', 'em', 'i', 'span', 'a', 'u', 'mark', 'code', 'small', 'sup', 'sub', 'abbr'}


class _Text(HTMLParser):
    """Rendered text of a note: inline tags join their neighbours, block tags and table cells separate them."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.skip += 1
        if tag not in INLINE:
            self.out.append(' ')

    def handle_endtag(self, tag):
        if tag in ('script', 'style') and self.skip:
            self.skip -= 1
        if tag not in INLINE:
            self.out.append(' ')

    def handle_data(self, data):
        if not self.skip:
            self.out.append(data)


class _Readable(HTMLParser):
    """Readable layout of a note (one block per line, table cells separated by ' | ') for authors."""
    BLOCK = {'p', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'div', 'br', 'section', 'ul', 'ol', 'table'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip = [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'):
            self.skip += 1
        if tag in self.BLOCK:
            self.out.append('\n')
        if tag in ('td', 'th'):
            self.out.append(' | ')

    def handle_endtag(self, tag):
        if tag in ('script', 'style') and self.skip:
            self.skip -= 1

    def handle_data(self, data):
        if not self.skip:
            self.out.append(data)


def readable_note(path):
    p = _Readable()
    p.feed(open(os.path.join(ROOT, path), encoding='utf-8', errors='replace').read())
    return re.sub(r'\n\s*\n+', '\n', re.sub(r'[ \t]+', ' ', ''.join(p.out))).strip()


def norm(s):
    s = html.unescape(s or '').lower()
    for a, b in (('\u2019', "'"), ('\u2018', "'"), ('\u201c', '"'), ('\u201d', '"'), ('\u2013', '-'), ('\u2014', '-'), ('\u00a0', ' ')):
        s = s.replace(a, b)
    return re.sub(r'\s+', ' ', s).strip()


_note_cache = {}


def note_text(path):
    if path not in _note_cache:
        full = os.path.join(ROOT, path)
        if not os.path.isfile(full):
            _note_cache[path] = None
        else:
            p = _Text()
            p.feed(open(full, encoding='utf-8', errors='replace').read())
            _note_cache[path] = norm(''.join(p.out))
    return _note_cache[path]


# ───────────────────────── max points (mirror of the engine's scoring maximum) ─────────────────────────
def resolve(item):
    if item.get('type') != 'trend':
        return item
    inner = dict(item.get('response') or {})
    inner['ehr'] = item.get('ehr')
    return inner


def max_points(item):
    r = resolve(item)
    t = r.get('type')
    if t in ('sata', 'select_n'):
        return len(r.get('correct', []))
    if t == 'matrix_mc':
        return len(r.get('rows', []))
    if t == 'matrix_mr':
        return sum(len(x.get('correct', [])) for x in r.get('rows', []))
    if t == 'grouping':
        return sum(1 for g in r.get('groups', []) for o in g.get('options', []) if o.get('correct'))
    if t == 'bowtie':
        return 5
    if t == 'highlight_text':
        return sum(1 for p in r.get('parts', []) if isinstance(p, dict) and p.get('correct'))
    if t == 'highlight_table':
        return sum(1 for row in r.get('rows', []) for c in row if isinstance(c, dict) and c.get('correct'))
    if t in ('dd_rationale', 'dnd_rationale'):
        return len(r['links']) if r.get('links') else 1
    return len(r.get('blanks', []))


def method_of(item):
    r = resolve(item)
    return r.get('scoring') or DEFAULT_METHOD.get(r.get('type'), 'zero_one')


# ───────────────────────── validation ─────────────────────────
class Report:
    def __init__(self, name):
        self.name, self.errors, self.warnings = name, [], []

    def err(self, where, msg):
        self.errors.append('%s: %s' % (where, msg))

    def warn(self, where, msg):
        self.warnings.append('%s: %s' % (where, msg))


def ids(lst, key='id'):
    return [str(x.get(key)) for x in lst if isinstance(x, dict)]


def need_why(rep, where, text, label):
    t = (text or '').strip()
    if len(t) < MIN_WHY:
        rep.err(where, '%s rationale missing or shorter than %d chars' % (label, MIN_WHY))
    elif GENERIC.search(t):
        rep.err(where, '%s rationale is generic; explain the clinical reasoning' % label)


def check_options(rep, where, opts, lo, hi):
    if not isinstance(opts, list) or not (lo <= len(opts) <= hi):
        rep.err(where, 'needs %d-%d options, found %s' % (lo, hi, len(opts) if isinstance(opts, list) else 'none'))
        return []
    i = ids(opts)
    if len(set(i)) != len(i):
        rep.err(where, 'duplicate option ids')
    texts = [norm(o.get('text', '')) for o in opts]
    if len(set(texts)) != len(texts):
        rep.err(where, 'duplicate option text')
    for o in opts:
        if not str(o.get('text', '')).strip():
            rep.err(where, 'empty option text')
        if BANNED_OPTION.match(str(o.get('text', '')).strip()):
            rep.err(where, '"all/none of the above" is not allowed')
    return i


def check_blanks(rep, where, r, template_required=True):
    blanks = r.get('blanks') or []
    if template_required:
        tpl = r.get('template', '')
        found = re.findall(r'\{\{\s*([^}]+?)\s*\}\}', tpl)
        if not tpl or not found:
            rep.err(where, 'template with {{id}} blanks required')
        if sorted(found) != sorted(ids(blanks)):
            rep.err(where, 'template blanks %s do not match blank ids %s' % (found, ids(blanks)))
    if len(set(ids(blanks))) != len(blanks):
        rep.err(where, 'duplicate blank ids')
    return blanks


def check_links(rep, where, r, blanks):
    links = r.get('links')
    if links is None:
        return
    flat = [str(x) for g in links for x in g]
    if sorted(flat) != sorted(ids(blanks)):
        rep.err(where, 'links must list every blank exactly once')


def check_dropdown_blanks(rep, where, blanks):
    for b in blanks:
        oid = check_options(rep, where + ' blank %s' % b.get('id'), b.get('options'), 3, 6)
        if str(b.get('correct')) not in oid:
            rep.err(where, 'blank %s: correct is not one of its options' % b.get('id'))
        for o in b.get('options', []):
            need_why(rep, where, o.get('rationale'), 'blank %s option %s' % (b.get('id'), o.get('id')))


def validate_body(rep, where, r):
    t = r.get('type')
    if t not in STANDALONE or t == 'trend':
        rep.err(where, 'unknown type %r' % t)
        return
    if t in ('sata', 'select_n'):
        oid = check_options(rep, where, r.get('options'), 5, 8)
        corr = [str(c) for c in r.get('correct', [])]
        if not all(c in oid for c in corr) or len(set(corr)) != len(corr):
            rep.err(where, 'correct ids must be unique ids of options')
        if t == 'sata' and not (2 <= len(corr) <= len(oid) - 1):
            rep.err(where, 'SATA needs >= 2 correct and at least one incorrect option')
        if t == 'select_n':
            n = r.get('n')
            if not isinstance(n, int) or not (2 <= n <= 5) or len(corr) != n:
                rep.err(where, 'select_n needs integer n (2-5) equal to the number of correct ids')
            elif n >= len(oid) - 1:
                rep.err(where, 'select_n needs at least two distractors')
        rat = r.get('rationale') or {}
        for o in r.get('options', []):
            need_why(rep, where, rat.get(str(o.get('id'))), 'option %s' % o.get('id'))
    elif t in ('matrix_mc', 'matrix_mr'):
        multi = t == 'matrix_mr'
        cols = r.get('columns') or []
        cid = ids(cols)
        if not ((3 if multi else 2) <= len(cols) <= (5 if multi else 4)) or len(set(cid)) != len(cid):
            rep.err(where, 'invalid columns')
        rows = r.get('rows') or []
        if not (3 <= len(rows) <= (6 if multi else 8)):
            rep.err(where, 'needs 3-%d rows' % (6 if multi else 8))
        if len(set(ids(rows))) != len(rows):
            rep.err(where, 'duplicate row ids')
        used = set()
        for row in rows:
            if multi:
                want = [str(c) for c in row.get('correct', [])]
                if not want or not all(c in cid for c in want):
                    rep.err(where, 'row %s: correct must be a non-empty list of column ids' % row.get('id'))
                if len(want) >= len(cid):
                    rep.warn(where, 'row %s: every column is correct (weak discrimination)' % row.get('id'))
                used.update(want)
            else:
                if str(row.get('correct')) not in cid:
                    rep.err(where, 'row %s: correct must be a column id' % row.get('id'))
                used.add(str(row.get('correct')))
            rat = row.get('rationale') or {}
            for c in cid:
                need_why(rep, where, rat.get(c), 'row %s / column %s' % (row.get('id'), c))
        if len(used) < 2:
            rep.err(where, 'every row has the same answer; use at least two different correct columns')
    elif t == 'grouping':
        groups = r.get('groups') or []
        if not (2 <= len(groups) <= 4):
            rep.err(where, 'needs 2-4 groups')
        if len(set(ids(groups))) != len(groups):
            rep.err(where, 'duplicate or missing group ids')
        for g in groups:
            opts = g.get('options') or []
            check_options(rep, where + ' group %s' % g.get('id'), opts, 3, 6)
            flags = [bool(o.get('correct')) for o in opts]
            if not any(flags) or all(flags):
                rep.err(where, 'group %s needs at least one correct and one incorrect option' % g.get('id'))
            for o in opts:
                need_why(rep, where, o.get('rationale'), 'group %s option %s' % (g.get('id'), o.get('id')))
    elif t == 'bowtie':
        a, c, p = r.get('actions') or [], r.get('conditions') or [], r.get('parameters') or []
        if (len(a), len(c), len(p)) != (5, 4, 5):
            rep.err(where, 'bowtie needs 5 actions, 4 conditions, 5 parameters (found %d/%d/%d)' % (len(a), len(c), len(p)))
        for nm, lst in (('actions', a), ('conditions', c), ('parameters', p)):
            check_options(rep, where + ' ' + nm, lst, 1, 9)
        corr = r.get('correct') or {}
        if len(corr.get('actions', [])) != 2 or len(corr.get('parameters', [])) != 2 or not corr.get('condition'):
            rep.err(where, 'correct needs 2 actions, 1 condition, 2 parameters')
        if not set(map(str, corr.get('actions', []))) <= set(ids(a)) or str(corr.get('condition')) not in ids(c) \
                or not set(map(str, corr.get('parameters', []))) <= set(ids(p)):
            rep.err(where, 'correct ids must exist in their pools')
        rat = r.get('rationale') or {}
        for o in a + c + p:
            need_why(rep, where, rat.get(str(o.get('id'))), 'option %s' % o.get('id'))
        allids = ids(a) + ids(c) + ids(p)
        if len(set(allids)) != len(allids):
            rep.err(where, 'bowtie option ids must be unique across the three pools')
    elif t in ('dd_cloze', 'dd_rationale'):
        blanks = check_blanks(rep, where, r)
        lo, hi = (2, 3) if t == 'dd_rationale' else (2, 4)
        if not (lo <= len(blanks) <= hi):
            rep.err(where, 'needs %d-%d blanks' % (lo, hi))
        check_dropdown_blanks(rep, where, blanks)
        check_links(rep, where, r, blanks)
    elif t == 'dd_table':
        blanks = check_blanks(rep, where, r, template_required=False)
        if len(blanks) < 3:
            rep.err(where, 'needs >= 3 drop-downs')
        rows = r.get('rows') or []
        if len(rows) < 3 or not r.get('columns'):
            rep.err(where, 'needs columns and >= 3 rows')
        refs = [str(c.get('blank')) for row in rows for c in row if isinstance(c, dict) and 'blank' in c]
        if sorted(refs) != sorted(ids(blanks)):
            rep.err(where, 'table blank cells %s do not match blank ids %s' % (refs, ids(blanks)))
        check_dropdown_blanks(rep, where, blanks)
    elif t in ('dnd_cloze', 'dnd_rationale'):
        blanks = check_blanks(rep, where, r)
        lo, hi = (2, 3) if t == 'dnd_rationale' else (2, 4)
        if not (lo <= len(blanks) <= hi):
            rep.err(where, 'needs %d-%d blanks' % (lo, hi))
        pool = r.get('pool') or []
        pid = check_options(rep, where + ' pool', pool, len(blanks) + 2, 9)
        corr = [str(b.get('correct')) for b in blanks]
        if not all(c in pid for c in corr) or len(set(corr)) != len(corr):
            rep.err(where, 'each blank needs a different correct pool id')
        for o in pool:
            need_why(rep, where, o.get('rationale'), 'pool %s' % o.get('id'))
        check_links(rep, where, r, blanks)
    elif t in ('highlight_text', 'highlight_table'):
        if t == 'highlight_text':
            sel = [p for p in r.get('parts', []) if isinstance(p, dict) and 'id' in p]
            size = sum(len(p) if isinstance(p, str) else len(str(p.get('text', ''))) for p in r.get('parts', []))
            if size < 180:
                rep.err(where, 'document text is too short to be realistic documentation')
        else:
            sel = [c for row in r.get('rows', []) for c in row if isinstance(c, dict) and 'id' in c]
            if not r.get('columns') or len(r.get('rows', [])) < 4:
                rep.err(where, 'needs columns and >= 4 rows')
            # Only the first column may be plain row labels. Every other cell must be clickable, otherwise a student cannot
            # tell which findings count and a plain cell that supports the answer can never be selected.
            plain = [str(c)[:30] for row in r.get('rows', []) for i, c in enumerate(row) if i > 0 and not isinstance(c, dict)]
            if plain:
                rep.err(where, 'every cell after the first column must be selectable ({id,text,correct,rationale}); plain cells found: %s' % plain[:4])
        good = [s for s in sel if s.get('correct')]
        if len(sel) < 6 or len(good) < 2 or len(sel) - len(good) < 2:
            rep.err(where, 'needs >= 6 selectable segments, >= 2 correct and >= 2 not correct (found %d selectable, %d correct)' % (len(sel), len(good)))
        if len(set(ids(sel))) != len(sel):
            rep.err(where, 'duplicate selectable ids')
        for s in sel:
            need_why(rep, where, s.get('rationale'), 'segment %s' % s.get('id'))


def validate_item(rep, where, item, case_step=None):
    t = item.get('type')
    if not str(item.get('key', '')).strip():
        rep.err(where, 'missing key')
    if len(str(item.get('stem', '')).strip()) < 40:
        rep.err(where, 'stem is missing or too short to set the scene')
    if item.get('scoring') and item['scoring'] not in ('zero_one', 'plus_minus', 'rationale'):
        rep.err(where, 'invalid scoring')
    if len(str(item.get('overall', '')).strip()) < 60:
        rep.err(where, '"overall" key-principle rationale missing (>= 60 chars)')
    if t == 'trend':
        resp = item.get('response') or {}
        if resp.get('type') not in TREND_INNER:
            rep.err(where, 'trend response.type must be one of %s' % TREND_INNER)
        tabs = (item.get('ehr') or {}).get('tabs') or []
        has_series = any(tb.get('columns') and tb.get('rows') and (len(tb['columns']) >= 4 or len(tb['rows']) >= 3) for tb in tabs)
        if not has_series:
            rep.err(where, 'trend needs an EHR table with >= 3 time points (columns or rows)')
        validate_body(rep, where + ' response', resp)
    else:
        validate_body(rep, where, item)
    if case_step is not None and item.get('step') != case_step:
        rep.err(where, 'step must be %d' % case_step)
    if item.get('ehr') is not None:
        tabs = item['ehr'].get('tabs') or []
        if not tabs or len(set(ids(tabs))) != len(tabs):
            rep.err(where, 'ehr.tabs missing or duplicate tab ids')
        for tb in tabs:
            if not (tb.get('paragraphs') or tb.get('items') or (tb.get('columns') and tb.get('rows'))):
                rep.err(where, 'ehr tab %s is empty' % tb.get('id'))
    elif case_step is not None or t == 'trend':
        rep.err(where, 'ehr is required here')


def validate_topic(path):
    rep = Report(os.path.relpath(path, HERE))
    try:
        d = json.load(open(path, encoding='utf-8'))
    except Exception as e:  # noqa: BLE001
        rep.err('file', 'not valid JSON: %s' % e)
        return rep
    for k in ('topic_id', 'topic', 'subject', 'note_path'):
        if not d.get(k):
            rep.err('file', 'missing %s' % k)
    note = note_text(d.get('note_path', ''))
    if note is None:
        rep.err('file', 'note_path does not exist: %s' % d.get('note_path'))
    items, case = d.get('items') or [], d.get('case_study') or {}
    types = [i.get('type') for i in items]
    for t in STANDALONE:
        if types.count(t) != 1:
            rep.err('items', 'expected exactly one %s item, found %d' % (t, types.count(t)))
    if len(items) != 14:
        rep.err('items', 'expected 14 standalone items, found %d' % len(items))
    steps = case.get('steps') or []
    if len(steps) != 6 or not case.get('title'):
        rep.err('case_study', 'needs a title and exactly 6 steps')
    keys = [i.get('key') for i in items] + [s.get('key') for s in steps]
    if len(set(keys)) != len(keys):
        rep.err('file', 'duplicate item keys')
    for it in items:
        validate_item(rep, 'item[%s]' % it.get('key'), it)
    prev_tabs = set()
    for n, st in enumerate(steps, 1):
        validate_item(rep, 'case step %d[%s]' % (n, st.get('key')), st, case_step=n)
        tabs = set(ids((st.get('ehr') or {}).get('tabs') or []))
        if not prev_tabs <= tabs:
            rep.err('case step %d' % n, 'EHR tabs must accumulate: step %d dropped %s' % (n, sorted(prev_tabs - tabs)))
        prev_tabs = tabs
    if len(steps) == 6:
        kinds = [s.get('type') for s in steps]
        if len(set(kinds)) < 4:
            rep.err('case_study', 'use >= 4 different NGN item types across the six steps (found %s)' % sorted(set(kinds)))
        if len(prev_tabs) < 3:
            rep.err('case_study', 'EHR needs >= 3 tabs by the final step')
    for it in items + steps:
        srcs = it.get('sources') or []
        w = 'item[%s]' % it.get('key')
        if not srcs:
            rep.err(w, 'sources (verbatim note quotes) required')
        for q in srcs:
            if len(q.strip()) < 14:
                rep.err(w, 'source quote too short: %r' % q)
            elif note is not None and norm(q) not in note:
                rep.err(w, 'source quote not found verbatim in the note: %r' % q[:90])
    if '$ngn$' in json.dumps(d):
        rep.err('file', 'contains the SQL delimiter $ngn$')
    return rep


# ───────────────────────── SQL ─────────────────────────
def slug(s):
    return re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')


def sql_str(s):
    return "'" + str(s).replace("'", "''") + "'"


def item_rows(d, topic_slug):
    out = []
    cid = '%s:case' % topic_slug
    for n, st in enumerate(d['case_study']['steps'], 1):
        data = dict(st)
        data['case'] = {'id': cid, 'title': d['case_study']['title'], 'step': n, 'step_name': CASE_STEPS[n - 1], 'total': 6}
        out.append((data, '%s:case:%d' % (topic_slug, n), cid, n))
    for it in d['items']:
        out.append((dict(it), '%s:%s' % (topic_slug, it['key']), None, None))
    return out


def build_sql(files, outpath):
    parts = ['-- GENERATED by TEST/ngn/ngn_tools.py build-sql. NGN questions only. Run NGN-SCHEMA.sql first.',
             '-- Adds rows; never updates or deletes an existing question. Safe to re-run: ngn_key is unique and conflicts are skipped.',
             'BEGIN;', '']
    total = 0
    for f in files:
        d = json.load(open(f, encoding='utf-8'))
        ts = slug(d['topic'])
        parts.append('-- ' + '-' * 70)
        parts.append('-- %s  >  %s   (note: %s)' % (d['subject'], d['topic'], d['note_path']))
        parts.append('DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM test_topics WHERE id = %s::uuid) THEN RAISE EXCEPTION %s; END IF; END $$;'
                     % (sql_str(d['topic_id']), sql_str('test_topics row %s (%s) not found' % (d['topic_id'], d['topic']))))
        rows = item_rows(d, ts)
        parts.append('INSERT INTO test_questions (topic_id, question, question_stem, options, correct_answer, rationale, category, is_multiple_choice,'
                     ' display_order, points, is_active, question_format, ngn_type, ngn_data, ngn_key, case_study_id, case_step, scoring_method) VALUES')
        vals = []
        for i, (data, key, cid, step) in enumerate(rows):
            body = dict(data)
            body['v'] = 1
            mp = max(1, max_points(body))
            vals.append("  (%s::uuid, %s, %s, '[]'::jsonb, '[]', %s, %s, false, %d, %d, true, 'ngn', %s, $ngn$%s$ngn$::jsonb, %s, %s, %s, %s)" % (
                sql_str(d['topic_id']), sql_str(body['stem']), sql_str(body['stem']), sql_str(body.get('overall', '')),
                sql_str('%s NGN v1 - %s' % (d['subject'], d['topic'])), 900000 + total + i, mp,
                sql_str(body['type']), json.dumps(body, ensure_ascii=False, separators=(',', ':')), sql_str(key),
                sql_str(cid) if cid else 'NULL', step if step else 'NULL', sql_str(method_of(body))))
        parts.append(',\n'.join(vals))
        parts.append('ON CONFLICT (ngn_key) WHERE ngn_key IS NOT NULL DO NOTHING;')
        parts.append('')
        total += len(rows)
    parts.append('COMMIT;')
    parts.append('-- Expected NGN rows added by this file: %d (20 per topic)' % total)
    with open(outpath, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(parts) + '\n')
    return total


# ───────────────────────── coverage ─────────────────────────
def _supabase():
    cfg = open(os.path.join(HERE, '..', 'js', 'supabase-config.js'), encoding='utf-8').read()
    key = re.search(r"anonKey:\s*'([^']+)'", cfg).group(1)
    base = re.search(r"url:\s*'([^']+)'", cfg).group(1) + '/rest/v1'
    import urllib.request

    def call(path, body=None):
        req = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers={'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
        return json.load(urllib.request.urlopen(req, timeout=90))
    return call


def live_snapshot(refresh):
    cache = os.path.join(HERE, '.live-topics.json')
    if refresh or not os.path.exists(cache):
        call = _supabase()
        snap = {
            'subjects': {s['id']: s['name'] for s in call('/test_subjects?select=id,name,display_order&order=display_order')},
            'topics': call('/test_topics?select=id,name,subject_id,note_id&status=eq.published&limit=1000'),
            'notes': {n['note_id']: n['path'] for n in call('/note_catalog?select=note_id,path&is_active=eq.true&limit=1000')},
            'counts': {}, 'ngn_counts': {},
        }
        try:
            for r in call('/rpc/get_topic_question_counts_by_format', {}):
                (snap['ngn_counts'] if r['question_format'] == 'ngn' else snap['counts'])[r['topic_id']] = r['question_count']
        except Exception:  # noqa: BLE001  (schema not applied yet: fall back to the total count)
            for r in call('/rpc/get_topic_question_counts', {}):
                snap['counts'][r['topic_id']] = r['question_count']
        json.dump(snap, open(cache, 'w'))
    return json.load(open(cache))


def coverage(topics_dir, refresh):
    live = live_snapshot(refresh)
    have = {}
    for f in glob.glob(os.path.join(topics_dir, '**', '*.json'), recursive=True):
        try:
            d = json.load(open(f, encoding='utf-8'))
            have[d.get('topic_id')] = (f, d)
        except Exception:  # noqa: BLE001
            continue
    head = '%-34s %-42s %8s %6s %6s %-7s %s'
    print(head % ('SYSTEM', 'TOPIC', 'EXISTING', 'NGN', 'VALID', 'FORMATS', 'NOTE / STATUS'))
    done = tot = gaps = 0
    for t in sorted(live['topics'], key=lambda x: (live['subjects'].get(x['subject_id'], ''), x['name'])):
        tot += 1
        sysname = live['subjects'].get(t['subject_id'], '?')
        existing = live['counts'].get(t['id'], 0)
        if not t.get('note_id'):
            gaps += 1
            print(head % (sysname[:34], t['name'][:42], existing, 0, '-', '-', 'GAP: no linked note, notes-only rule blocks authoring'))
            continue
        f, d = have.get(t['id'], (None, None))
        if not d:
            print(head % (sysname[:34], t['name'][:42], existing, live['ngn_counts'].get(t['id'], 0), '-', '-', 'pending: ' + live['notes'].get(t['note_id'], '')))
            continue
        rep = validate_topic(f)
        fmt = '%d/14' % len({i['type'] for i in d.get('items', [])} & set(STANDALONE))
        n = len(d.get('items', [])) + len((d.get('case_study') or {}).get('steps', []))
        done += not rep.errors
        print(head % (sysname[:34], t['name'][:42], existing, n, 'OK' if not rep.errors else 'FAIL', fmt, live['notes'].get(t['note_id'], '')))
    print('\nTopics with a complete, valid NGN set: %d of %d  (%d topics have no linked note)' % (done, tot, gaps))


# ───────────────────────── CLI ─────────────────────────
def expand(paths):
    files = []
    for p in paths:
        files += sorted(glob.glob(os.path.join(p, '**', '*.json'), recursive=True)) if os.path.isdir(p) else [p]
    return files


def update_sql(files, outpath):
    """UPDATE statements for questions that already exist (matched by ngn_key). Used when an authored item is corrected."""
    parts = ['-- GENERATED by TEST/ngn/ngn_tools.py update-sql. Corrects existing NGN rows by ngn_key (no inserts, no deletes).', 'BEGIN;', '']
    total = 0
    for f in files:
        d = json.load(open(f, encoding='utf-8'))
        ts = slug(d['topic'])
        for data, key, cid, step in item_rows(d, ts):
            body = dict(data)
            body['v'] = 1
            parts.append("UPDATE test_questions SET question = %s, question_stem = %s, rationale = %s, points = %d, ngn_data = $ngn$%s$ngn$::jsonb, scoring_method = %s"
                         " WHERE ngn_key = %s AND question_format = 'ngn';" % (
                             sql_str(body['stem']), sql_str(body['stem']), sql_str(body.get('overall', '')), max(1, max_points(body)),
                             json.dumps(body, ensure_ascii=False, separators=(',', ':')), sql_str(method_of(body)), sql_str(key)))
            total += 1
    parts.append('COMMIT;')
    with open(outpath, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(parts) + '\n')
    return total


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    n = sub.add_parser('note')
    n.add_argument('path')
    v = sub.add_parser('validate')
    v.add_argument('paths', nargs='*', default=[os.path.join(HERE, 'topics')])
    b = sub.add_parser('build-sql')
    b.add_argument('paths', nargs='+')
    b.add_argument('--out', required=True)
    u = sub.add_parser('update-sql')
    u.add_argument('paths', nargs='+')
    u.add_argument('--out', required=True)
    c = sub.add_parser('coverage')
    c.add_argument('dir', nargs='?', default=os.path.join(HERE, 'topics'))
    c.add_argument('--refresh', action='store_true')
    a = ap.parse_args()
    if a.cmd == 'note':
        print(readable_note(a.path))
    if a.cmd == 'validate':
        bad = 0
        for f in expand(a.paths):
            r = validate_topic(f)
            print(('FAIL ' if r.errors else 'ok   ') + r.name)
            for e in r.errors:
                print('   ERROR', e)
            for w in r.warnings:
                print('   warn ', w)
            bad += bool(r.errors)
        sys.exit(1 if bad else 0)
    if a.cmd == 'build-sql':
        files = expand(a.paths)
        for f in files:
            if validate_topic(f).errors:
                sys.exit('refusing to build: %s does not validate' % f)
        print('wrote %s with %d NGN questions' % (a.out, build_sql(files, a.out)))
    if a.cmd == 'update-sql':
        files = expand(a.paths)
        for f in files:
            if validate_topic(f).errors:
                sys.exit('refusing to build: %s does not validate' % f)
        print('wrote %s with %d UPDATE statements' % (a.out, update_sql(files, a.out)))
    if a.cmd == 'coverage':
        coverage(a.dir, a.refresh)


if __name__ == '__main__':
    main()
