/* simulation-engine.js
   Condition-agnostic virtual-patient engine for the admin-only Simulation page (simulation.html).
   All clinical content (items, findings, explanations, sources) comes from a "condition" object that is
   delivered by the admin-only RPC get_simulation_scenario(); this file contains no clinical content.
   Patient state is a discrete stage (0 stable … 5 deceased) so only findings defined in the notes are shown. */
(function (root) {
  'use strict';

  const CATS = ['vitals', 'labs', 'dx', 'diagnosis', 'meds', 'tx', 'nursing'];
  const CODE = 'code';   // resuscitation items, available only while the patient is in cardiac arrest
  const ALL_CATS = CATS.concat([CODE]);
  const CAT_LABEL = {
    code: 'Resuscitation',
    vitals: 'Vital Signs', labs: 'Laboratory Tests', dx: 'Diagnostic Procedures & Imaging',
    diagnosis: 'Medical Diagnoses', meds: 'Medications', tx: 'Medical Treatments', nursing: 'Nursing Actions & Interventions'
  };
  const VERDICT_LABEL = {
    appropriate: 'Appropriate', acceptable: 'Acceptable — partial credit', unnecessary: 'Unnecessary',
    incorrect: 'Incorrect', dangerous: 'Dangerous', premature: 'Right action, wrong time',
    wrongOrder: 'Correct, but out of priority order', peek: 'Not selected'
  };
  const BASE = { appropriate: 4, acceptable: 2, unnecessary: -1, incorrect: -3, dangerous: -8, premature: -0.5, wrongOrder: 1.5 };
  const WEIGHT = { vitals: 0.5, labs: 0.75, dx: 1, diagnosis: 1, meds: 1.5, tx: 2, nursing: 1.25, code: 1.5 };
  const DEFAULT_MIN = { vitals: 0.5, labs: 1, dx: 3, diagnosis: 0, meds: 1, tx: 3, nursing: 1, code: 0.17 };
  const NCJMM_DEFAULT = { vitals: 'Recognize cues', labs: 'Analyze cues', dx: 'Analyze cues', diagnosis: 'Prioritize hypotheses', meds: 'Generate solutions', tx: 'Generate solutions', nursing: 'Take action', code: 'Take action' };
  const ADPIE_DEFAULT = { vitals: 'Assessment', labs: 'Assessment', dx: 'Assessment', diagnosis: 'Diagnosis', meds: 'Implementation', tx: 'Implementation', nursing: 'Implementation', code: 'Implementation' };
  const NCJMM_STEPS = ['Recognize cues', 'Analyze cues', 'Prioritize hypotheses', 'Generate solutions', 'Take action', 'Evaluate outcomes'];
  const DX_FULL = 15, DX_PARTIAL = 5, DX_WRONG = -3;
  const BONUS = { sequence: 8, drain: 8, recognition: 8, outcome: 10 };

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class SimulationEngine {
    constructor(content, opts) {
      opts = opts || {};
      this.c = content;
      this.variant = content.variant;
      this.difficulty = content.difficulty[opts.difficulty] ? opts.difficulty : 'moderate';
      this.diff = content.difficulty[this.difficulty];
      this.patient = opts.patient || {};
      this.settings = content.settings;
      this.seed = opts.seed != null ? opts.seed : Math.floor(Math.random() * 2 ** 31);
      const overrides = (this.variant && this.variant.itemOverrides) || {};
      this.items = content.items.map((i) => Object.assign({}, i, overrides[i.id] || {}));
      this.byId = {};
      this.items.forEach((i) => { this.byId[i.id] = i; });
      const rng = mulberry32(this.seed);
      this.order = {};
      ALL_CATS.forEach((cat) => {
        const arr = this.items.filter((i) => i.cat === cat).map((i) => i.id);
        for (let k = arr.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); [arr[k], arr[j]] = [arr[j], arr[k]]; }
        this.order[cat] = arr;
      });
      this.shown = this._pickSymptoms();
      this.undoStack = [];
      this.state = this._initialState();
      this._log('admin', 'Simulation started (' + this.diff.label + ').');
    }

    /* Three presenting symptoms, drawn from the condition's pool for the chosen difficulty (works for any condition). */
    _pickSymptoms() {
      const pool = this.c.presentingByDifficulty && this.c.presentingByDifficulty[this.difficulty];
      if (!pool || !pool.length) return this.c.presentingSymptoms.map((t) => ({ text: t, meaning: '', src: [] }));
      const rng = mulberry32(this.seed + 101); const a = pool.slice();
      for (let k = a.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); [a[k], a[j]] = [a[j], a[k]]; }
      return a.slice(0, 3);
    }

    /* ---------- state ---------- */
    _initialState() {
      return {
        stage: this.diff.startStage, simMin: 0, holdUntil: 0, driftAcc: 0,
        flags: {}, selected: {}, peeked: {}, order: [], revealed: {}, revealAll: false,
        code: null, dead: false, ended: false, endReason: '',
        catIdx: 0, dxCorrect: false, wrongDx: 0, extraSymptoms: [], log: []
      };
    }
    _log(kind, text, extra) {
      this.state.log.push(Object.assign({ t: this.state.simMin, kind, text, stage: this.state.stage }, extra || {}));
    }
    _push() { this.undoStack.push(clone(this.state)); if (this.undoStack.length > 200) this.undoStack.shift(); }
    stageInfo(stage) { return this.c.stages[stage === undefined ? this.state.stage : stage]; }
    clock() {
      const total = Math.floor(this.state.simMin * 60);
      return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
    }

    /* ---------- time ---------- */
    _advance(min) {
      const s = this.state; const events = [];
      if (!(min > 0)) return events;
      const old = s.simMin; s.simMin += min;
      if (s.stage >= 1 && s.stage <= 3 && !s.flags.drained) {
        const eff = Math.max(0, s.simMin - Math.max(old, s.holdUntil));
        s.driftAcc += eff;
        const pace = this.diff.paceMin;
        while (s.driftAcc >= pace && s.stage < 4) {
          s.driftAcc -= pace; s.stage += 1;
          if (s.stage === 4) { this._startArrest(); const m = 'Critical! The patient is unresponsive with no pulse — cardiac arrest. Start resuscitation.'; events.push({ kind: 'arrest', text: m }); this._log('event', m); break; }
          const m = 'Time passes without relief of the compression: the patient is now ' + this.stageInfo().label.toLowerCase() + '.';
          events.push({ kind: 'worse', text: m }); this._log('event', m);
        }
      }
      if (s.stage === 4 && s.code && s.code.active) {
        const c = s.code;
        if (c.compressions) c.cprMin += min; else c.noFlowMin += min;
        c.codeMin += min;
        const end = this._codeLimit();
        if (end) events.push({ kind: 'dead', text: end });
      }
      return events;
    }
    /* ---------- cardiac arrest / resuscitation ---------- */
    _startArrest() {
      const s = this.state; const A = this.c.arrest;
      s.stage = 4; s.driftAcc = 0;
      s.code = {
        active: true, startMin: s.simMin, compStarted: false, compressions: false, cprMin: 0, noFlowMin: 0, codeMin: 0,
        cycleStart: s.simMin, lastSwitch: s.simMin, padsOn: false, airway: false, rhythm: A.startRhythm, rhythmKnown: false,
        epi: 0, lastEpi: null, shocks: 0, causeTreated: false, counts: {}, result: ''
      };
    }
    _codeLimit() {
      const s = this.state; const c = s.code; const st = this.c.arrest.settings;
      let why = '';
      if (c.noFlowMin >= st.maxNoFlowMin) why = 'The brain went without circulation for too long: no effective compressions for ' + Math.round(c.noFlowMin) + ' minutes.';
      else if (c.codeMin >= st.maxCodeMin) why = 'Resuscitation has continued for ' + Math.round(c.codeMin) + ' minutes without return of circulation, and the reversible cause was not corrected.';
      if (!why) return '';
      return this._declareDeath(why);
    }
    _declareDeath(why) {
      const s = this.state; const c = s.code;
      s.stage = 5; s.dead = true; c.active = false; c.result = 'unsuccessful';
      const m = 'Fatal error! Despite resuscitation efforts, your patient could not be stabilized. ' + why;
      this._log('event', m); return m;
    }
    terminateCode() {
      const s = this.state; if (!s.code || !s.code.active) return false;
      this._push(); this._declareDeath('Resuscitation was stopped by the administrator.'); return true;
    }
    _tryRosc() {
      const s = this.state; const c = s.code; const st = this.c.arrest.settings;
      if (!c || !c.active || !c.causeTreated || c.cprMin < st.minCprBeforeRosc) return false;
      s.stage = 1; s.driftAcc = 0; c.active = false; c.compressions = false; c.result = 'rosc'; s.flags.rosc = true; s.flags.roscAt = s.simMin;
      this._log('event', 'Return of spontaneous circulation.'); return true;
    }
    tick(dtSec) {
      const s = this.state;
      if (s.ended || s.dead) return [];
      if (s.holdUntil && s.simMin >= s.holdUntil && s.holdUntil > 0 && !s.flags.holdNoted) {
        s.flags.holdNoted = true;
      }
      return this._advance(dtSec / 60);
    }

    /* ---------- items ---------- */
    item(id) { return this.byId[id]; }
    isLocked(item) {
      const code = this.state.code;
      if (item.cat === CODE) return !(code && code.active);
      if (this.state.stage === 4 && code && code.active) return true;   // in a code, only resuscitation actions apply
      if (item.cat !== 'nursing' || item.early) return false;
      return !this.nursingUnlocked();
    }
    nursingUnlocked() {
      const s = this.state;
      if (s.catIdx >= CATS.length - 1 || s.flags.drained) return true;
      const treated = Object.keys(s.selected).some((id) => ['meds', 'tx'].includes(this.byId[id].cat));
      return s.dxCorrect && treated;
    }
    _when(w) { return !!this.state.flags[w]; }
    _effective(item) { return item; }
    _result(item) {
      const s = this.state;
      let r = { text: item.text || '', flag: item.flag || '', gap: item.gap || '', ref: item.ref || '' };
      if (item.monitor) {
        const m = this.c.monitor[item.monitor]; const e = m.stages[String(s.stage)] || {};
        r = { text: e.text || '', flag: e.flag || '', gap: e.gap || '', ref: m.ref || '' };
      } else if (item.byStage && item.byStage[String(s.stage)]) {
        const b = item.byStage[String(s.stage)];
        r.text = b.text !== undefined ? b.text : r.text;
        r.flag = b.flag !== undefined ? b.flag : r.flag;
        r.gap = b.gap !== undefined ? b.gap : r.gap;
      }
      if (item.cat === 'vitals' && !item.monitor && s.stage >= 4) {
        r = { text: s.stage === 4 ? 'The patient is pulseless (PEA) — begin resuscitation' : 'No signs of life', flag: 'Critical', gap: '', ref: item.ref || '' };
      }
      return r;
    }
    _frameworks(item) {
      const fw = item.fw || {};
      return {
        abc: fw.abc || '', maslow: fw.maslow || (item.cat === 'nursing' || item.cat === 'meds' || item.cat === 'tx' ? 'Physiological' : ''),
        adpie: fw.adpie || ADPIE_DEFAULT[item.cat], ncjmm: fw.ncjmm || NCJMM_DEFAULT[item.cat]
      };
    }
    _view(item, verdict, why, resp, extra) {
      const r = this._result(item);
      const srcNames = (item.src || []).map((k) => this.c.sources[k] || k);
      const notFit = (item.cat === 'labs' || item.cat === 'dx') && (verdict === 'unnecessary' || verdict === 'incorrect');
      return Object.assign({
        id: item.id, cat: item.cat, name: item.name, verdict, verdictLabel: VERDICT_LABEL[verdict],
        lead: notFit ? 'Incorrect selection. This investigation is not clinically indicated for the patient’s current condition.' : '',
        text: r.text, flag: r.flag, gap: r.gap, ref: r.ref, why: why || '', resp: resp || '',
        review: item.review || '', sources: srcNames, fw: this._frameworks(item)
      }, extra || {});
    }
    /* Admin "peek": shows an option's result without selecting it (no effect, no score). */
    peek(id) {
      const item = this.byId[id]; if (!item) return null;
      const eff = this._effective(item);
      const v = this._view(item, eff.v, eff.why, eff.resp, { peek: true, verdictLabel: 'Revealed by administrator — not selected' });
      this.state.peeked[id] = v; return v;
    }
    revealAllResults() { this.state.revealAll = true; Object.keys(this.byId).forEach((id) => { if (!this.state.selected[id]) this.peek(id); }); this._log('admin', 'Administrator revealed all results (display only, not scored).'); }

    /* ---------- selection ---------- */
    select(id) {
      const s = this.state; const item = this.byId[id];
      if (!item) return { ok: false, reason: 'unknown' };
      if (s.ended) return { ok: false, reason: 'ended' };
      if (s.dead) return { ok: false, reason: 'dead' };
      if (s.selected[id] && !item.repeat) return { ok: false, reason: 'already' };
      if (item.cat === CODE && !(s.code && s.code.active)) return { ok: false, reason: 'nocode' };
      if (item.cat !== CODE && s.code && s.code.active) return { ok: false, reason: 'arrest' };
      if (this.isLocked(item)) return { ok: false, reason: 'locked' };
      this._push();
      if (item.cat === CODE) return this._selectCode(item);
      const beforeStage = s.stage; const wasArrest = false;
      const beforeMon = this._monitorSnapshot();
      const events = [];
      const eff = this._effective(item);
      events.push(...this._advance(eff.min !== undefined ? eff.min : DEFAULT_MIN[item.cat]));
      const stageAfterTime = s.stage;

      let verdict = eff.v; let why = eff.why; let resp = eff.resp; let applyFx = true;
      const extra = {};
      if (eff.when && !this._when(eff.when)) { verdict = 'premature'; why = eff.prematureWhy || why; resp = 'Not yet — nothing has changed.'; applyFx = false; }
      else if (item.cat === 'nursing' && item.tier && eff.v === 'appropriate' && !wasArrest) {
        // once fluid has been drained, the pre-drainage emergency steps (tiers 1–3) no longer outrank follow-up care
        const out = this.items.filter((o) => o.cat === 'nursing' && o.tier && o.v === 'appropriate' && o.id !== id && !s.selected[o.id] && (!o.when || this._when(o.when)) && !(s.flags.drained && o.tier <= 3));
        if (out.length) {
          const minTier = Math.min(...out.map((o) => o.tier));
          if (item.tier - minTier >= 2) {
            const first = out.find((o) => o.tier === minTier);
            verdict = 'wrongOrder';
            why = (eff.why || '') + ' This is correct, but not yet: “' + first.name + '” should come first — ' + (first.prioWhy || 'it is the higher priority.');
            extra.firstId = first.id;
          }
        }
      }

      // diagnosis scoring is attempt based
      let pts;
      if (item.cat === 'diagnosis') {
        if (item.correct) { pts = Math.max(6, DX_FULL - 3 * Math.min(s.wrongDx, 3)); s.dxCorrect = true; }
        else if (item.partial || verdict === 'acceptable') { pts = DX_PARTIAL; }
        else { pts = DX_WRONG * this.diff.penalty; s.wrongDx += 1; }
      } else {
        pts = BASE[verdict] * WEIGHT[item.cat];
        if (pts > 0 && item.key) pts *= 2;
        if (pts < 0) pts *= this.diff.penalty;
        if (verdict === 'wrongOrder') pts = BASE.wrongOrder * WEIGHT[item.cat] * (item.key ? 2 : 1);
        if (verdict === 'appropriate' && item.cat === 'tx' && item.fx && item.fx.drain && !s.flags.hydrated && !wasArrest) pts *= 0.75;
      }

      const notes = [];
      if (applyFx) {
        const fx = eff.fx || {};
        if (fx.hydrate) {
          s.flags.hydrated = true; s.holdUntil = Math.max(s.holdUntil, s.simMin + this.settings.holdMin); s.driftAcc = 0;
          if (s.flags.drained && s.stage === 1) { s.stage = 0; notes.push('Intravenous fluids restore the blood pressure after aspiration.'); }
        }
        if (fx.drain) {
          s.flags.drained = true; s.flags.drainedAt = s.simMin;
          if (s.flags.hydrated) { s.stage = 0; }
          else { s.stage = 1; notes.push('The patient was not hydrated before aspiration — aspiration can lead to hypotension. IV fluids are needed.'); }
        }
        if (fx.stage) {
          s.stage += fx.stage; s.driftAcc = 0;
          if (s.stage > 3) this._startArrest();
        }
        if (fx.symptom) s.extraSymptoms.push(fx.symptom);
        (eff.reveal || []).forEach((k) => { s.revealed[k] = true; });
      } else { (eff.reveal || []).forEach(() => {}); }

      const died = false;
      const newArrest = beforeStage < 4 && s.stage === 4;

      const view = this._view(item, verdict, why, resp, Object.assign({ pts: Math.round(pts * 10) / 10, notes }, extra));
      // the result shown is the measurement at the time of selection (before the effect of this action)
      s.selected[id] = view; s.order.push(id); delete s.peeked[id];
      view.atMin = s.simMin; view.stageBefore = beforeStage; view.stageAfter = s.stage;

      // patient response lines
      const lines = [];
      if (resp) lines.push(resp);
      notes.forEach((n) => lines.push(n));
      if (newArrest) lines.push('Critical error! The patient has developed pulseless electrical activity (PEA). Initiate emergency interventions immediately.');
      const after = this._monitorSnapshot();
      Object.keys(after).forEach((k) => {
        if (s.revealed[k] && beforeMon[k] !== after[k] && s.stage < 4) lines.push(this.c.monitor[k].label + ': ' + beforeMon[k] + ' → ' + after[k]);
      });
      if (beforeStage !== s.stage || stageAfterTime !== beforeStage) {
        lines.push('Patient status: ' + this.stageInfo(beforeStage).label + ' → ' + this.stageInfo().label);
      }
      view.patientResponse = lines;
      view.improved = s.stage < beforeStage; view.worsened = s.stage > beforeStage;
      this._log('action', CAT_LABEL[item.cat] + ': ' + item.name, { itemId: id, verdict, stageBefore: beforeStage, stageAfter: s.stage, response: lines.join(' ') });
      if (died) this._log('event', 'Patient deceased.');
      return { ok: true, view, events, dead: died, arrest: newArrest };
    }

    /* ---------- resuscitation (cardiac arrest) ---------- */
    _codeEval(item) {
      const s = this.state, c = s.code, A = this.c.arrest, st = A.settings, now = s.simMin;
      const rh = A.rhythms[c.rhythm];
      const o = { v: item.v, why: item.why || '', resp: item.resp || '', text: item.text || '', flag: item.flag || '', min: item.min !== undefined ? item.min : DEFAULT_MIN.code, apply: true, effect: item.kind, notes: [] };
      const stop = (why, resp) => { o.v = 'premature'; o.why = why; o.resp = resp || 'Not yet — nothing has changed.'; o.text = ''; o.apply = false; o.min = 0; };
      const needAccess = () => !s.flags.ivAccess;
      switch (item.kind) {
        case 'comp': if (c.compressions) stop('Compressions are already in progress.', 'Compressions are already running.'); break;
        case 'pads': if (c.padsOn) stop('The monitor and pads are already attached.', 'Already attached.'); break;
        case 'airway': if (c.airway) stop('The airway is already open and breaths are being given.', 'Already done.'); break;
        case 'airway2': if (!c.airway) stop('Open the airway and start breaths before an advanced airway.', 'Not yet.'); break;
        case 'access': if (s.flags.ivAccess) stop('IV access is already in place.', 'Access already established.'); break;
        case 'help': if (c.called) stop('The team has already been called.', 'Team already responding.'); break;
        case 'rhythm':
          if (!c.padsOn) { stop('Attach the monitor or defibrillator pads before analyzing the rhythm.', 'No rhythm is available yet.'); break; }
          if (c.compressions && now - c.cycleStart < st.earlyCheckMin) { o.v = 'unnecessary'; o.why = 'Rhythm checks come about every ' + st.cycleMin + ' minutes; each check interrupts compressions. ' + o.why; }
          o.text = rh.label + ' — ' + rh.text;
          break;
        case 'shock':
          if (!c.padsOn || !c.rhythmKnown) { stop('Analyze the rhythm first (pads on, then a rhythm check). Never deliver a shock without knowing the rhythm.', 'No shock delivered.'); break; }
          if (!rh.shockable) { o.v = 'incorrect'; o.why = 'Defibrillation is for shockable rhythms (V-fib, pulseless V-tach). ' + rh.label + ' is not shockable: continue CPR, give epinephrine and treat the reversible cause.'; o.resp = 'No shock advised for ' + rh.label + '. The shock did not help.'; }
          else { o.v = 'appropriate'; o.why = rh.label + ' is shockable: deliver the shock, then resume CPR immediately.'; o.resp = 'Shock delivered. Resume compressions immediately.'; }
          break;
        case 'switch':
          if (now - c.lastSwitch >= st.cycleMin) o.v = 'appropriate'; else { o.v = 'unnecessary'; o.why = 'Compressors are switched about every ' + st.cycleMin + ' minutes to prevent fatigue; it is too soon. ' + (item.why || ''); }
          break;
        case 'epi':
          if (needAccess()) { stop('IV/IO access is needed before giving a medication.', 'No access — dose not given.'); break; }
          if (c.lastEpi !== null && now - c.lastEpi < st.epiMinIntervalMin) { stop('Epinephrine is repeated every 3–5 minutes. The last dose was given too recently.', 'Too soon for another dose.'); }
          break;
        case 'vaso': if (needAccess()) stop('IV/IO access is needed before giving a medication.', 'No access — dose not given.'); break;
        case 'antiarrhythmic':
          if (needAccess()) { stop('IV/IO access is needed before giving a medication.', 'No access — dose not given.'); break; }
          if (rh.shockable) { o.v = 'appropriate'; o.why = rh.label + ' is shockable, so an antiarrhythmic is indicated after the shocks.'; } break;
        case 'cause':
          if (item.fixes && c.causeTreated) stop('This cause has already been treated.', 'Already treated.');
          break;
        default: break;
      }
      if (o.apply && !c.compStarted && !['check', 'reassess', 'help', 'comp'].includes(item.kind) && ['appropriate', 'acceptable'].includes(o.v)) {
        o.v = 'wrongOrder'; o.why += ' Compressions come first (C-A-B): start them within 10 seconds of recognizing the arrest.';
      }
      return o;
    }
    _selectCode(item) {
      const s = this.state, c = s.code, A = this.c.arrest, now = s.simMin;
      const beforeStage = s.stage; const events = [];
      const o = this._codeEval(item);
      const notes = [];
      if (o.apply) {
        switch (o.effect) {
          case 'comp': c.compressions = true; if (!c.compStarted) { c.compStarted = true; c.cycleStart = now; } break;
          case 'pads': c.padsOn = true; break;
          case 'airway': c.airway = true; break;
          case 'hyper': c.noFlowMin += 1; notes.push('Intrathoracic pressure rises and cardiac output during CPR falls.'); break;
          case 'access': s.flags.ivAccess = true; break;
          case 'help': c.called = true; break;
          case 'check': case 'reassess': if (c.compStarted) { c.compressions = false; notes.push('Compressions paused for the check.'); } break;
          case 'rhythm': c.compressions = false; c.rhythmKnown = true; c.cycleStart = now; notes.push('Compressions paused for the rhythm check.'); break;
          case 'shock': {
            const rh = A.rhythms[c.rhythm]; c.compressions = false; c.shocks += 1; c.cycleStart = now;
            if (rh.shockable && rh.afterShock && A.rhythms[rh.afterShock]) { c.rhythm = rh.afterShock; c.rhythmKnown = false; notes.push('The rhythm may have changed — reanalyze after 2 minutes of CPR.'); }
            break;
          }
          case 'switch': c.lastSwitch = now; break;
          case 'epi': c.epi += 1; c.lastEpi = now; break;
          case 'vaso': c.vaso = (c.vaso || 0) + 1; break;
          case 'cause':
            if (item.fixes) { c.causeTreated = true; s.flags.drained = true; s.flags.drainedAt = now; }
            if (item.supportive) { s.flags.hydrated = true; }
            break;
          default: break;
        }
      }
      let rosc = false;
      if (o.apply && ['check', 'reassess', 'rhythm'].includes(o.effect)) rosc = this._tryRosc();
      if (rosc) { o.text = 'Return of spontaneous circulation: pulse palpable, spontaneous breathing, SpO₂ detectable.'; o.resp = 'The patient’s condition has improved following the emergency intervention.'; o.v = 'appropriate'; o.flag = ''; }
      else if (o.apply && ['check', 'reassess'].includes(o.effect) && c.causeTreated) { o.text = 'No pulse, no breathing, no detectable SpO₂ yet — continue CPR.'; }
      events.push(...this._advance(o.min));
      const died = s.dead;

      const id = item.id; const cnt = (c.counts[id] || 0) + 1; c.counts[id] = cnt;
      let pts = BASE[o.v] * WEIGHT.code;
      if (pts > 0 && item.key) pts *= 2;
      if (pts < 0) pts *= this.diff.penalty;
      if (o.v === 'wrongOrder') pts = BASE.wrongOrder * WEIGHT.code * (item.key ? 2 : 1);
      if (pts > 0 && cnt > 1) pts = 0;   // repeated correct actions are not scored again
      if (o.v === 'wrongOrder' && cnt > 1) pts = 0;

      const view = this._view(item, o.v, o.why, o.resp, { pts: Math.round(pts * 10) / 10, notes, text: o.text, flag: o.flag, count: cnt });
      const first = !s.selected[id];
      s.selected[id] = view; if (first) s.order.push(id); delete s.peeked[id];
      view.atMin = s.simMin; view.stageBefore = beforeStage; view.stageAfter = s.stage;
      const lines = [o.text, o.resp].concat(notes).filter(Boolean);
      events.forEach((e) => { if (e.kind === 'dead') lines.push(e.text); });
      view.patientResponse = lines; view.improved = rosc; view.worsened = died;
      this._log('action', CAT_LABEL.code + ': ' + item.name, { itemId: id, verdict: o.v, stageBefore: beforeStage, stageAfter: s.stage, response: lines.join(' ') });
      return { ok: true, view, events, dead: died, arrest: false, rosc };
    }

    /* ---------- monitor ---------- */
    _monitorSnapshot() {
      const s = this.state; const o = {};
      ['bp', 'hr', 'ecg', 'resp', 'spo2'].forEach((k) => { o[k] = (this.c.monitor[k].stages[String(s.stage)] || {}).text || ''; });
      return o;
    }
    monitor() {
      const s = this.state; const m = this.c.monitor; const st = String(s.stage);
      const cells = {};
      ['bp', 'hr', 'ecg', 'resp', 'spo2'].forEach((k) => {
        const e = m[k].stages[st] || {};
        cells[k] = { label: m[k].label, revealed: !!(s.revealed[k] || s.revealAll), text: e.text || '', flag: e.flag || '', gap: e.gap || '', ref: m[k].ref || '' };
      });
      let symptoms = this.shown.map((x) => x.text);
      const add = (list) => list.forEach((t) => { const n = t.toLowerCase(); if (!symptoms.some((x) => { const y = x.toLowerCase(); return y.startsWith(n.slice(0, 12)) || n.startsWith(y.slice(0, 12)); })) symptoms.push(t); });
      const by = m.symptomsByStage;
      if (s.stage === 0) symptoms = by['0'].slice();
      else if (s.stage >= 4) symptoms = by[st].slice();
      else {
        if (s.stage >= 2 && this.diff.startStage < 2) add(by['2']);
        if (s.stage >= 3) add(by['3']);
        add(s.extraSymptoms);
      }
      const c = s.code; let codeInfo = null;
      if (c) {
        const A = this.c.arrest; const rh = A.rhythms[c.rhythm]; const st = A.settings;
        codeInfo = {
          active: c.active, result: c.result, compressions: c.compressions, compStarted: c.compStarted,
          cycleLeft: Math.max(0, st.cycleMin - (s.simMin - c.cycleStart)), checkDue: c.active && c.compStarted && s.simMin - c.cycleStart >= st.cycleMin,
          rhythm: c.rhythmKnown ? rh.label : null, shockable: c.rhythmKnown ? !!rh.shockable : null, epi: c.epi, lastEpiAgo: c.lastEpi === null ? null : s.simMin - c.lastEpi,
          shocks: c.shocks, noFlow: c.noFlowMin, elapsed: c.active ? c.codeMin : c.codeMin, ivAccess: !!s.flags.ivAccess, padsOn: c.padsOn, airway: c.airway
        };
        if (s.stage === 4 && c.active) {
          const ov = { bp: 'No pulse — no blood pressure', hr: 'No pulse', ecg: c.rhythmKnown ? rh.label : 'Rhythm not yet assessed', resp: 'Not breathing', spo2: 'Not detectable' };
          Object.keys(ov).forEach((k) => { cells[k] = Object.assign({}, cells[k], { revealed: true, text: ov[k], flag: 'Critical', gap: '' }); });
        }
      }
      return {
        status: Object.assign({ stage: s.stage }, this.stageInfo()), cells, code: codeInfo,
        loc: m.loc.stages[st], pain: m.pain.stages[st], symptoms, clock: this.clock(), dead: s.dead, ended: s.ended
      };
    }
    intro() {
      return {
        age: this.patient.age, gender: this.patient.gender, symptoms: this.shown.map((x) => x.text),
        history: this.diff.showHistory ? this.variant.history : '', hint: this.diff.hint ? this.c.hint : ''
      };
    }

    /* ---------- administrator controls ---------- */
    undo() {
      if (!this.undoStack.length) return false;
      this.state = this.undoStack.pop(); this._log('admin', 'Administrator undid the last action.'); return true;
    }
    resetPatient() {
      this._push(); const s = this.state;
      s.stage = this.diff.startStage; s.flags = {}; s.code = null; s.dead = false; s.ended = false;
      s.holdUntil = 0; s.driftAcc = 0; s.extraSymptoms = [];
      this._log('admin', 'Administrator reset the patient status to the starting condition.');
    }
    advanceStage() {
      const s = this.state; if (s.catIdx >= CATS.length - 1) return s.catIdx;
      this._push(); s.catIdx += 1; this._log('admin', 'Administrator advanced to: ' + CAT_LABEL[CATS[s.catIdx]] + '.');
      return s.catIdx;
    }
    end(reason) {
      const s = this.state; if (s.ended) return; this._push();
      s.ended = true; s.endReason = reason || 'Ended by administrator'; this._log('admin', 'Simulation ended: ' + s.endReason + '.');
    }

    /* ---------- scoring & report ---------- */
    _maxPoints() {
      let max = 0;
      this.items.forEach((i) => {
        if (i.cat === 'diagnosis' || i.v !== 'appropriate' || i.when === 'rosc' || i.arrestOnly || (i.cat === CODE && !this.state.code)) return;
        max += BASE.appropriate * WEIGHT[i.cat] * (i.key ? 2 : 1);
      });
      return max + DX_FULL + BONUS.sequence + BONUS.drain + BONUS.recognition + BONUS.outcome;
    }
    score() {
      const s = this.state; const comp = {};
      ALL_CATS.forEach((c) => { comp[c] = { earned: 0, possible: 0, count: 0 }; });
      this.items.forEach((i) => { if (i.cat === 'diagnosis') { if (i.correct) comp.diagnosis.possible += DX_FULL; return; } if (i.cat === CODE && !s.code) return; if (i.v === 'appropriate' && !i.arrestOnly && i.when !== 'rosc') comp[i.cat].possible += BASE.appropriate * WEIGHT[i.cat] * (i.key ? 2 : 1); });
      Object.values(s.selected).forEach((v) => { comp[v.cat].earned += v.pts; comp[v.cat].count += 1; });
      // sequence
      const seq = s.order.map((id) => this.byId[id]).filter((i) => i.cat === 'nursing' && i.tier && s.selected[i.id] && ['appropriate', 'wrongOrder'].includes(s.selected[i.id].verdict) && i.v === 'appropriate');
      let ok = 0, tot = 0;
      for (let a = 0; a < seq.length; a++) for (let b = a + 1; b < seq.length; b++) { tot++; if (seq[a].tier <= seq[b].tier) ok++; }
      const sequence = tot ? BONUS.sequence * (ok / tot) : 0;
      // delay to drainage
      const par = this.settings.drainParMin[this.difficulty];
      const drainedAt = s.flags.drained ? s.flags.drainedAt : null;
      const drain = drainedAt === null ? 0 : BONUS.drain * clamp(1 - Math.max(0, drainedAt - par) / par, 0, 1);
      // recognition of critical findings
      const sel = (id) => !!s.selected[id];
      const rec = (sel('v_bp') ? 2 : 0) + (sel('v_jvd') ? 2 : 0) + (sel('v_heart') ? 2 : 0) + (sel('v_pulsus') ? 2 : 0);
      const outcomeBy = { 0: BONUS.outcome, 1: 6, 2: 3, 3: 0, 4: 0, 5: 0 };
      const outcome = outcomeBy[s.stage];
      const base = Object.values(comp).reduce((a, c) => a + c.earned, 0);
      const earned = base + sequence + drain + rec + outcome;
      const max = this._maxPoints();
      let pct = clamp(Math.round(100 * earned / max), 0, 100);
      if (s.dead) pct = Math.min(pct, 49);
      return { pct, earned: Math.round(earned * 10) / 10, max: Math.round(max * 10) / 10, comp, sequence, drain, recognition: rec, outcome, drainedAt, par };
    }
    outcomeLabel() {
      const s = this.state;
      if (s.dead) return 'Deceased — resuscitation was unsuccessful.';
      if (s.stage === 4) return 'Cardiac arrest — resuscitation not completed.';
      if (s.flags.rosc && s.stage >= 1) return 'Survived the cardiac arrest — return of spontaneous circulation; requires continued care.';
      if (s.flags.rosc) return 'Survived the cardiac arrest — return of spontaneous circulation and now stable.';
      if (s.flags.drained && s.stage <= 1) return s.stage === 0 ? 'Survived — hemodynamically stable after drainage.' : 'Survived — improved after drainage; requires monitoring.';
      if (s.stage === 3) return 'Critical — the compression was not relieved.';
      if (s.stage === 2) return 'Deteriorating — the compression was not relieved.';
      return 'Unresolved — the compression was not relieved.';
    }
    report() {
      const s = this.state; const sc = this.score();
      const sel = s.order.map((id) => s.selected[id]);
      const wrong = sel.filter((v) => ['unnecessary', 'incorrect', 'dangerous', 'premature', 'wrongOrder'].includes(v.verdict) || (v.cat === 'diagnosis' && v.verdict !== 'appropriate'));
      const missed = this.items.filter((i) => i.v === 'appropriate' && !i.arrestOnly && i.when !== 'rosc' && (i.cat !== CODE || !!s.code) && !s.selected[i.id] && (i.key || (i.cat === 'nursing' && i.tier && i.tier <= 3)));
      const nursing = this.items.filter((i) => i.cat === 'nursing' && i.tier && i.v === 'appropriate' && i.when !== 'rosc').sort((a, b) => a.tier - b.tier)
        .map((i) => ({ id: i.id, name: i.name, tier: i.tier, why: i.why, done: !!s.selected[i.id], position: s.order.indexOf(i.id) + 1 }));
      const essential = this.items.filter((i) => (i.cat === 'labs' || i.cat === 'dx') && i.v === 'appropriate').map((i) => ({ id: i.id, name: i.name, why: i.why, done: !!s.selected[i.id] }));
      const treat = this.items.filter((i) => (i.cat === 'meds' || i.cat === 'tx') && i.v === 'appropriate').map((i) => ({ id: i.id, name: i.name, why: i.why, done: !!s.selected[i.id] }));
      const ncjmm = {}; NCJMM_STEPS.forEach((k) => { ncjmm[k] = { good: 0, total: 0 }; });
      sel.forEach((v) => { const k = v.fw.ncjmm; if (!ncjmm[k]) return; ncjmm[k].total += 1; if (v.verdict === 'appropriate' || v.verdict === 'acceptable') ncjmm[k].good += 1; });
      return {
        condition: this.c.title, patient: this.patient, variant: this.variant, difficulty: this.diff.label,
        outcome: this.outcomeLabel(), score: sc, timeline: s.log.slice(), selections: sel, incorrect: wrong, missed,
        nursingOrder: nursing, essential, treatments: treat, ncjmm, debrief: this.c.debrief, clock: this.clock(),
        shown: this.shown, sources: this.c.sources, code: s.code ? { result: s.code.result || (s.code.active ? 'ongoing' : ''), minutes: s.code.codeMin, noFlow: s.code.noFlowMin, epi: s.code.epi, shocks: s.code.shocks, rosc: !!s.flags.rosc } : null
      };
    }
  }

  SimulationEngine.CATS = CATS; SimulationEngine.CODE = CODE; SimulationEngine.CAT_LABEL = CAT_LABEL; SimulationEngine.VERDICT_LABEL = VERDICT_LABEL; SimulationEngine.NCJMM_STEPS = NCJMM_STEPS;
  root.SimulationEngine = SimulationEngine;
  if (typeof module !== 'undefined' && module.exports) module.exports = SimulationEngine;
})(typeof window !== 'undefined' ? window : globalThis);
