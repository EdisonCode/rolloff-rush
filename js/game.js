/*
 * Roll-off Rush — the playable board. All the dispatch rules live in engine.js;
 * this file only draws the map, the call queue and the truck lanes, and turns
 * taps into moves.
 */
{
  const E = window.DispatchEngine;
  const S = 10; // svg units per mile
  const T0 = E.RULES.shiftStart;
  const SPAN = 11 * 60; // lanes show 7am to 6pm
  const TRUCK = ['--t0', '--t1', '--t2'];
  const LETTER = { D: 'D', P: 'P', E: 'S' };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let st = null;
  let ticker = null;
  let anim = null;
  let toastTimer = null;
  let drag = null; // pointer drag in progress
  let suppressClickUntil = 0;

  // ---------- state ----------

  function levelFor(id) {
    if (id === 'daily') return Object.assign({}, E.DAILY, { seed: E.dailySeed() });
    return E.LEVELS.find((l) => l.id === id) || E.LEVELS[0];
  }

  function newGame(levelId) {
    const level = levelFor(levelId);
    const scn = E.makeScenario(level);
    stopTimers();
    st = {
      levelId: level.id, level, scn,
      phase: 'intro', elapsed: 0, arrived: 0,
      routes: Array.from({ length: scn.trucks }, () => []),
      queue: [], missed: [], holdUntil: {},
      sel: null, history: [], result: null, view: 'mine', runClock: null,
    };
    drawScenery();
  }

  function job(id) { return st.scn.jobById[id]; }
  function levelTitle() { return st.level.number ? 'Level ' + st.level.number + ' · ' + st.level.name : st.level.name; }
  function allIn() { return st.arrived >= st.scn.jobs.length; }

  function findOnBoard(id) {
    for (let ti = 0; ti < st.routes.length; ti++) {
      const pos = st.routes[ti].findIndex((it) => it.jobId === id);
      if (pos >= 0) return { ti, pos };
    }
    return null;
  }

  function pushHistory() {
    st.history.push(JSON.stringify({ routes: st.routes, queue: st.queue, holdUntil: st.holdUntil }));
    if (st.history.length > 50) st.history.shift();
  }

  function undo() {
    const last = st.history.pop();
    if (!last || st.phase !== 'plan') return;
    const s = JSON.parse(last);
    st.routes = s.routes;
    // a call that timed out since stays missed
    st.queue = s.queue.filter((id) => !st.missed.includes(id));
    st.holdUntil = s.holdUntil;
    st.sel = null;
    render();
  }

  // ---------- clock ----------

  function startTimer() {
    stopTimers();
    ticker = setInterval(tick, 250);
  }

  function stopTimers() {
    if (ticker) clearInterval(ticker);
    if (anim) cancelAnimationFrame(anim);
    ticker = null;
    anim = null;
  }

  function tick() {
    if (!st || st.phase !== 'plan' || document.hidden) return;
    st.elapsed += 0.25;
    let changed = false;
    while (!allIn() && st.scn.jobs[st.arrived].arriveAt <= st.elapsed) arrive();
    if (st.arrived && st.queue.length) changed = st.queue.some((id) => st.holdUntil[id] <= st.elapsed);
    for (const id of st.queue.slice()) {
      if (st.holdUntil[id] > st.elapsed) continue;
      st.queue = st.queue.filter((x) => x !== id);
      st.missed.push(id);
      if (st.sel && st.sel.jobId === id) st.sel = null;
      toast('Call dropped: ' + job(id).label, 'bad');
    }
    if (drag) { st.dirty = st.dirty || changed; renderTimers(); return; }
    if (changed || st.dirty) { st.dirty = false; render(); } else renderTimers();
  }

  function arrive() {
    const j = st.scn.jobs[st.arrived++];
    st.queue.push(j.id);
    st.holdUntil[j.id] = st.elapsed + st.scn.hold;
    st.dirty = true;
  }

  function nextCallNow() {
    if (allIn()) return;
    st.elapsed = Math.max(st.elapsed, st.scn.jobs[st.arrived].arriveAt);
    arrive();
    st.dirty = false;
    render();
  }

  // ---------- moves ----------

  function select(id, from) {
    if (st.phase !== 'plan' || st.view !== 'mine') return;
    st.sel = st.sel && st.sel.jobId === id ? null : { jobId: id, from };
    render();
  }

  function place(ti, pos) {
    if (!st.sel) return;
    const id = st.sel.jobId;
    if (!st.queue.includes(id) && !findOnBoard(id)) { st.sel = null; render(); return; }
    pushHistory();
    let item = { jobId: id, dump: job(id).type === 'D' ? null : E.nearestDump(job(id)) };
    const at = findOnBoard(id);
    if (at) {
      item = st.routes[at.ti][at.pos];
      st.routes[at.ti].splice(at.pos, 1);
      if (at.ti === ti && at.pos < pos) pos--;
    }
    st.queue = st.queue.filter((x) => x !== id);
    st.routes[ti].splice(pos, 0, item);
    st.sel = null;
    const sim = E.simulateTruck(st.scn, st.routes[ti]);
    const stop = sim.stops.find((s) => s.kind === 'job' && s.jobId === id);
    const after = st.routes[ti][pos + 1] && sim.stops.find((s) => s.kind === 'job' && s.jobId === st.routes[ti][pos + 1].jobId);
    if ((stop && stop.chained) || (after && after.chained)) toast('Chain! The dumped can goes straight to the next job', 'good');
    else if (stop && stop.late) toast('That arrival is late for its window', 'bad');
    render();
  }

  function setDump(dumpId) {
    const at = st.sel && findOnBoard(st.sel.jobId);
    if (!at) return;
    pushHistory();
    st.routes[at.ti][at.pos].dump = dumpId;
    render();
  }

  // One tap on a pickup or swap flips its dump, and says what that did to the day.
  function toggleDump(id) {
    const at = findOnBoard(id);
    if (!at) return;
    const route = st.routes[at.ti];
    const before = E.simulateTruck(st.scn, route).profit;
    const ids = st.scn.dumps.map((d) => d.id);
    const cur = route[at.pos].dump || ids[0];
    pushHistory();
    route[at.pos].dump = ids[(ids.indexOf(cur) + 1) % ids.length];
    const d = E.dumpById(route[at.pos].dump);
    const delta = E.simulateTruck(st.scn, route).profit - before;
    st.sel = null;
    render();
    toast('Now dumping at ' + d.short + ' $' + d.fee + ' · day ' + (delta >= 0 ? '+' : '') + E.money(delta), delta >= 0 ? 'good' : 'bad');
  }

  function unassign() {
    const at = st.sel && findOnBoard(st.sel.jobId);
    if (!at) return;
    pushHistory();
    const id = st.sel.jobId;
    st.routes[at.ti].splice(at.pos, 1);
    st.queue.push(id);
    st.holdUntil[id] = st.elapsed + st.scn.hold;
    st.sel = null;
    render();
  }

  // ---------- run the day ----------

  function startRun() {
    st.missed.push(...st.queue);
    st.queue = [];
    while (!allIn()) st.missed.push(st.scn.jobs[st.arrived++].id);
    st.sel = null;
    const mine = E.scorePlan(st.scn, { routes: st.routes });
    const opt = E.optimize(st.scn);
    const best = E.scorePlan(st.scn, opt);
    st.result = { mine, opt, best, tips: E.explain(st.scn, mine, best), grade: E.grade(mine.profit, best.profit) };
    saveBest(mine.profit);
    st.phase = 'run';
    stopTimers();
    const endT = Math.max(E.RULES.shiftEnd, ...mine.trucks.map((t) => t.end));
    const ms = reduced ? 0 : 8000;
    const t0 = performance.now();
    const frame = (now) => {
      const k = ms ? Math.min(1, (now - t0) / ms) : 1;
      st.runClock = T0 + (endT - T0) * k;
      render();
      if (k < 1) anim = requestAnimationFrame(frame);
      else finishRun();
    };
    anim = requestAnimationFrame(frame);
  }

  function finishRun() {
    stopTimers();
    st.phase = 'result';
    st.runClock = null;
    render();
    showResult();
  }

  // ---------- storage (this browser only) ----------

  function bestKey(id) {
    return 'rolloff-rush:best:' + (id === 'daily' ? 'daily:' + E.dailySeed() : id);
  }

  function loadBest(id) {
    try { const v = localStorage.getItem(bestKey(id)); return v == null ? null : Number(v); } catch (e) { return null; }
  }

  function saveBest(profit) {
    try {
      const prev = loadBest(st.levelId);
      if (prev == null || profit > prev) localStorage.setItem(bestKey(st.levelId), String(Math.round(profit)));
    } catch (e) { /* private mode: scores simply are not remembered */ }
  }

  // ---------- drawing: map ----------

  let sceneryHtml = '';

  function drawScenery() {
    const rng = E.mulberry32(42);
    const keep = [E.FACILITIES.yard].concat(E.FACILITIES.dumps);
    const near = (x, y, d) => keep.some((p) => Math.hypot(p.x * S - x, p.y * S - y) < d);
    let blocks = '', trees = '';
    for (let i = 0; i < 90; i++) {
      const x = rng() * 236, y = rng() * 156, w = 3 + rng() * 5, h = 3 + rng() * 4;
      if (near(x, y, 22)) continue;
      blocks += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx=".8"/>';
    }
    for (let i = 0; i < 70; i++) {
      const x = rng() * 240, y = rng() * 160;
      if (near(x, y, 20)) continue;
      trees += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + (1.4 + rng() * 1.6).toFixed(1) + '"/>';
    }
    const y = E.FACILITIES.yard, tr = E.dumpById('T'), co = E.dumpById('C');
    const lbl = 'paint-order="stroke" stroke="var(--land)" stroke-width="3" fill="var(--ink)" font-size="6.5" font-weight="800" text-anchor="middle"';
    sceneryHtml =
      '<rect width="240" height="160" fill="var(--land)"/>' +
      '<path d="M-5 128 C40 110 70 150 118 132 S190 76 245 88" fill="none" stroke="var(--water)" stroke-width="7" stroke-linecap="round"/>' +
      '<g stroke="var(--road)" stroke-width="3.2" stroke-linecap="round" fill="none">' +
      '<path d="M0 96 H240"/><path d="M150 0 V160"/><path d="M60 90 L110 45 L215 125"/><path d="M20 0 L60 90 L40 160"/></g>' +
      '<g fill="var(--block)">' + blocks + '</g>' +
      '<g fill="#7fa36f" opacity=".55">' + trees + '</g>' +
      // yard: fenced lot with a row of cans
      '<g transform="translate(' + y.x * S + ' ' + y.y * S + ')">' +
      '<rect x="-14" y="-9" width="28" height="18" rx="2" fill="var(--card)" stroke="var(--steel)" stroke-width="1.4" stroke-dasharray="2 1.2"/>' +
      [-9, -3, 3, 9].map((cx) => '<path d="M' + (cx - 2.6) + ' -4 h5.2 l-.8 5 h-3.6z" fill="var(--steel)"/>').join('') +
      '<text y="17" ' + lbl + '>Yard</text></g>' +
      // transfer station: building with a pitched roof
      '<g transform="translate(' + tr.x * S + ' ' + tr.y * S + ')">' +
      '<path d="M-12 -2 L0 -11 L12 -2z" fill="#8a6d3b"/><rect x="-11" y="-2" width="22" height="11" fill="#b39566"/>' +
      '<rect x="-4" y="2" width="8" height="7" fill="#5b4626"/>' +
      '<text y="18" ' + lbl + '>Transfer $' + tr.fee + '</text></g>' +
      // county landfill: a long mound
      '<g transform="translate(' + co.x * S + ' ' + co.y * S + ')">' +
      '<path d="M-17 6 C-11 -9 11 -11 17 6z" fill="#8f7a52"/><path d="M-17 6 C-11 -9 0 -10 3 -9 C-4 -4 -8 2 -9 6z" fill="#a89064"/>' +
      '<text y="15" ' + lbl + '>County $' + co.fee + '</text></g>';
  }

  function truckPos(sim, t) {
    let p = { x: st.scn.yard.x, y: st.scn.yard.y };
    for (const l of sim.legs) {
      if (t >= l.t1) { p = l.to; continue; }
      if (t >= l.t0) {
        const k = (t - l.t0) / (l.t1 - l.t0);
        p = { x: l.from.x + (l.to.x - l.from.x) * k, y: l.from.y + (l.to.y - l.from.y) * k };
      }
      break;
    }
    return p;
  }

  function drawMap(routes, sims) {
    let lines = '';
    sims.forEach((sim, ti) => {
      const c = 'var(' + TRUCK[ti] + ')';
      for (const l of sim.legs) {
        lines += '<line x1="' + l.from.x * S + '" y1="' + l.from.y * S + '" x2="' + l.to.x * S + '" y2="' + l.to.y * S + '" stroke="' +
          (l.dead ? 'var(--alert)' : c) + '" stroke-width="' + (l.dead ? 1.1 : 1.8) + '"' + (l.dead ? ' stroke-dasharray="2.5 2"' : '') + ' stroke-linecap="round"/>';
      }
    });
    const onTruck = {};
    routes.forEach((r, ti) => r.forEach((it) => { onTruck[it.jobId] = ti; }));
    const shown = st.phase === 'plan' ? st.scn.jobs.slice(0, st.arrived) : st.scn.jobs;
    const pins = shown.map((j) => {
      const ti = onTruck[j.id];
      const at = ' transform="translate(' + j.x * S + ' ' + j.y * S + ')">';
      const title = '<title>' + esc(E.TYPE_NAMES[j.type] + ' ' + j.size + 'yd, ' + j.label + (j.win ? ', ' + j.win.label : '') +
        (ti != null ? ', on truck ' + (ti + 1) : st.queue.includes(j.id) ? ', waiting' : ', dropped')) + '</title>';
      if (ti != null) {
        // dispatched: a small dot in the truck's colour
        return '<g class="pin done"' + at + title +
          '<circle r="5" fill="var(' + TRUCK[ti] + ')" stroke="var(--card)" stroke-width="1"/>' +
          '<text y="1.9" font-size="5.4" font-weight="800" fill="#fff" text-anchor="middle">' + (ti + 1) + '</text></g>';
      }
      if (!st.queue.includes(j.id)) {
        // dropped: a grey cross
        return '<g class="pin dropped"' + at + title +
          '<circle r="3.6" fill="var(--soft)" opacity=".6"/><path d="M-1.8 -1.8 L1.8 1.8 M1.8 -1.8 L-1.8 1.8" stroke="var(--land)" stroke-width="1.1"/></g>';
      }
      const cls = ['pin', 'waiting'];
      if (st.sel && st.sel.jobId === j.id) cls.push('sel');
      return '<g class="' + cls.join(' ') + '" data-job="' + j.id + '"' + at + title +
        '<circle class="ring" r="6" fill="none" stroke="var(--' + j.type + ')" stroke-width="1.5"/>' +
        '<circle r="12" fill="transparent"/>' +
        '<path class="can" d="M-7 -4.5 H7 L5.2 4.5 H-5.2z" fill="var(--' + j.type + ')" stroke="var(--card)" stroke-width=".8"/>' +
        '<text y="2.1" font-size="5.6" font-weight="800" fill="#fff" text-anchor="middle">' + LETTER[j.type] + j.size + '</text>' +
        (j.win ? '<text y="11" font-size="5" font-weight="800" text-anchor="middle" fill="var(--ink)" paint-order="stroke" stroke="var(--land)" stroke-width="2.5">' + j.win.label + '</text>' : '') +
        '</g>';
    }).join('');
    let trucks = '';
    if (st.runClock != null) {
      trucks = sims.map((sim, ti) => {
        const p = truckPos(sim, st.runClock);
        return '<g transform="translate(' + p.x * S + ' ' + p.y * S + ')"><rect x="-6" y="-4" width="9" height="6" rx="1" fill="var(' + TRUCK[ti] + ')" stroke="#fff" stroke-width=".8"/>' +
          '<rect x="3" y="-3" width="4" height="5" rx="1" fill="var(' + TRUCK[ti] + ')" stroke="#fff" stroke-width=".8"/></g>';
      }).join('');
    }
    $('map').innerHTML = sceneryHtml + '<g>' + lines + '</g>' + pins + trucks;
  }

  // ---------- drawing: board ----------

  function pct(t) { return Math.max(0, Math.min(100, ((t - T0) / SPAN) * 100)); }

  function laneBar(sim) {
    const seg = (a, b, cls) => '<i class="' + cls + '" style="left:' + pct(a).toFixed(2) + '%;width:' + (pct(b) - pct(a)).toFixed(2) + '%"></i>';
    let h = '';
    for (const l of sim.legs) h += seg(l.t0, l.t1, l.dead ? 'dead' : 'drive');
    for (const s of sim.stops) {
      if (s.kind === 'home') continue;
      h += seg(s.t0, s.t1, s.kind === 'job' ? 'work' : s.kind);
    }
    return '<div class="bar" aria-hidden="true">' + h + '<i class="five"></i></div>';
  }

  function renderLanes(routes, sims, readOnly) {
    const selId = st.sel && st.sel.jobId;
    const lanes = routes.map((r, ti) => {
      const sim = sims[ti];
      const stops = {};
      sim.stops.filter((s) => s.kind === 'job').forEach((s) => { stops[s.jobId] = s; });
      const slot = (pos) => (!readOnly && st.sel
        ? '<button class="slot" type="button" data-t="' + ti + '" data-p="' + pos + '" aria-label="Put it on truck ' + (ti + 1) + ' at stop ' + (pos + 1) + '">+</button>'
        : '');
      let chips = '';
      r.forEach((it, k) => {
        const j = job(it.jobId);
        const s = stops[it.jobId];
        chips += slot(k);
        if (s.chained) chips += '<span class="link" title="Chained: no yard trip">chain</span>';
        const sub = j.type === 'D' ? (j.win ? j.win.label : 'deliver') : 'to ' + E.dumpById(it.dump || sim.stops.find((x) => x.kind === 'dump' && x.jobId === j.id).dump).short;
        chips += '<button class="chip' + (s.late ? ' late' : '') + (selId === j.id ? ' sel' : '') + '" type="button" style="--c:var(--' + j.type + ')" data-chip="' + j.id + '"' +
          ' aria-label="' + esc(E.TYPE_NAMES[j.type] + ' ' + j.size + ' yard, ' + j.label + (s.late ? ', late' : '')) + '">' +
          '<b>' + LETTER[j.type] + j.size + '</b><small>' + sub + (j.type !== 'D' && !readOnly ? ' ⇄' : '') + (j.win && j.type !== 'D' ? ' · ' + j.win.label : '') + '</small></button>';
      });
      chips += slot(r.length);
      if (!r.length && !st.sel) chips = '<span class="hint">Drag a call here</span>';
      const back = r.length ? 'back ' + E.clock(sim.end) : 'parked';
      const ot = sim.overtimeMin > 0 ? '<span class="ot">' + Math.round(sim.overtimeMin) + ' min overtime</span>' : '';
      const late = sim.late.length ? '<span class="ot">' + sim.late.length + ' late</span>' : '';
      return '<div class="lane' + (st.sel && !readOnly ? ' target' : '') + '" data-ti="' + ti + '" style="--c:var(' + TRUCK[ti] + ')">' +
        '<div class="lane-head"><b>Truck ' + (ti + 1) + '</b><span>' + r.length + (r.length === 1 ? ' job · ' : ' jobs · ') + back + ' · ' + Math.round(sim.miles) + ' mi</span>' + ot + late + '</div>' +
        '<div class="chips">' + chips + '</div>' + laneBar(sim) + '</div>';
    });
    $('lanes').innerHTML = lanes.join('') +
      '<div class="barscale" aria-hidden="true"><span style="left:0">7am</span><span style="left:' + pct(720) + '%">noon</span><span style="left:' + pct(1020) + '%">5pm</span></div>';
  }

  function renderTally() {
    const onBoard = st.routes.reduce((n, r) => n + r.length, 0);
    const dropped = st.missed.filter((id) => !findOnBoard(id)).length;
    const coming = st.scn.jobs.length - st.arrived;
    $('tally').innerHTML = '<b>' + st.queue.length + '</b> waiting · <b>' + onBoard + '</b> on trucks · <b>' + dropped + '</b> dropped' +
      (coming ? ' · ' + coming + ' still to call' : '');
  }

  function renderQueue() {
    renderTally();
    if (st.view !== 'mine' || st.phase !== 'plan') {
      $('queue').innerHTML = '<span class="empty">' + (st.view === 'opt' ? 'Showing the optimizer’s board.' : 'Day is running.') + '</span>';
      return;
    }
    if (!st.queue.length) {
      $('queue').innerHTML = '<span class="empty">' + (allIn() ? 'All calls answered.' : 'Phones are quiet… for now.') + '</span>';
      return;
    }
    $('queue').innerHTML = st.queue.map((id) => {
      const j = job(id);
      return '<button class="call' + (st.sel && st.sel.jobId === id ? ' sel' : '') + '" type="button" style="--c:var(--' + j.type + ')" data-call="' + id + '">' +
        '<b>' + E.TYPE_NAMES[j.type] + ' · ' + j.size + 'yd</b>' +
        '<small>' + esc(j.label) + '</small>' +
        '<small>' + (j.win ? '<span class="win">' + j.win.label + ' only</span>' : 'Any time') + '</small>' +
        '<span class="timer"><i></i></span></button>';
    }).join('');
    renderTimers();
  }

  function renderTimers() {
    for (const el of document.querySelectorAll('.call[data-call]')) {
      const left = (st.holdUntil[el.dataset.call] - st.elapsed) / st.scn.hold;
      el.querySelector('.timer i').style.width = Math.max(0, left * 100).toFixed(1) + '%';
      el.classList.toggle('urgent', left < 0.3);
    }
  }

  function renderSelBar() {
    const bar = $('selBar');
    if (st.view === 'opt') {
      bar.hidden = false;
      bar.innerHTML = '<p><b>The optimizer’s board.</b> Same calls, same rules. Compare its chains and dump runs with yours.</p>' +
        '<button type="button" data-act="mine">Show my board</button><button type="button" data-act="results">Back to results</button>';
      return;
    }
    if (!st.sel || st.phase !== 'plan') { bar.hidden = true; bar.innerHTML = ''; return; }
    const j = job(st.sel.jobId);
    const at = findOnBoard(j.id);
    let h = '<p><b>' + E.TYPE_NAMES[j.type] + ' ' + j.size + 'yd</b> · ' + esc(j.label) + (j.win ? ' · ' + j.win.label + ' only' : '') +
      '. ' + (at ? 'Tap a + to move it.' : 'Tap a + on a truck to place it.') + '</p>';
    if (at && j.type !== 'D') {
      const cur = st.routes[at.ti][at.pos].dump;
      h += st.scn.dumps.map((d) => '<button type="button" data-act="dump" data-dump="' + d.id + '" aria-pressed="' + (cur === d.id) + '">Dump at ' + d.short + ' $' + d.fee + '</button>').join('');
    }
    if (at) h += '<button type="button" data-act="unassign">Back to calls</button>';
    h += '<button type="button" data-act="cancel">Cancel</button>';
    bar.hidden = false;
    bar.innerHTML = h;
  }

  function renderHeader(score) {
    $('levelName').textContent = levelTitle();
    if (st.runClock != null) {
      $('callCount').previousElementSibling.textContent = 'Clock';
      $('callCount').textContent = E.clock(st.runClock);
    } else {
      $('callCount').previousElementSibling.textContent = 'Calls';
      $('callCount').textContent = st.arrived + ' of ' + st.scn.jobs.length;
    }
    $('profit').textContent = E.money(score.profit);
    $('undoBtn').disabled = st.phase !== 'plan' || !st.history.length;
    const run = $('runBtn');
    run.classList.remove('ready');
    if (st.phase === 'run') { run.disabled = false; run.textContent = 'Skip to results'; return; }
    if (st.phase === 'result') { run.disabled = false; run.textContent = 'See results'; return; }
    if (st.phase !== 'plan') { run.disabled = true; run.textContent = 'Start the shift first'; return; }
    if (!allIn() && !st.queue.length) { run.disabled = false; run.textContent = 'Next call now'; return; }
    if (!allIn()) { run.disabled = true; run.textContent = 'Calls still coming'; return; }
    run.disabled = false;
    run.textContent = st.queue.length ? 'Run the day (' + st.queue.length + ' unplaced)' : 'Run the day';
    if (!st.queue.length) run.classList.add('ready');
  }

  function render() {
    const routes = st.view === 'opt' && st.result ? st.result.opt.routes : st.routes;
    const sims = routes.map((r) => E.simulateTruck(st.scn, r));
    const score = st.view === 'opt' && st.result ? st.result.best : E.scorePlan(st.scn, { routes });
    drawMap(routes, sims);
    renderQueue();
    renderLanes(routes, sims, st.view === 'opt' || st.phase !== 'plan');
    renderSelBar();
    renderHeader(score);
  }

  // ---------- toast ----------

  function toast(msg, kind) {
    const el = $('toast');
    el.textContent = msg;
    el.style.background = kind === 'good' ? 'var(--E)' : 'var(--alert)';
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---------- panels ----------

  function openPanel(html) {
    $('panel').innerHTML = html;
    $('overlay').hidden = false;
    const first = $('panel').querySelector('.primary, button');
    if (first) first.focus();
  }

  function closePanel() { $('overlay').hidden = true; }

  function showIntro() {
    openPanel(
      '<header><p>' + (st.level.number ? 'Level ' + st.level.number : 'Today’s board') + '</p><h2 id="panelTitle">' + esc(st.level.name) + '</h2></header>' +
      '<div class="body"><p><b>' + esc(st.level.lesson) + '</b></p>' +
      '<ol class="steps">' +
      '<li>Calls drop in at the top. Drag each one onto a truck. Each truck runs its jobs left to right; drag a job along the row to reorder it, or back up to the calls to take it off.</li>' +
      '<li>Pickups and swaps haul a full can to a dump. Tap one on a truck to switch between Transfer and County; the message tells you what it did to the day.</li>' +
      '<li>Callers only wait so long. Once every call is placed, run the day and see how the optimizer would have built the same board.</li>' +
      '</ol>' +
      '<p>You have ' + st.scn.trucks + ' trucks and ' + st.scn.jobs.length + ' calls coming. Drivers are paid 7am to 5pm either way; miles cost $' + E.RULES.costPerMile.toFixed(2) + ' each.</p>' +
      '<div class="btns"><button class="primary" type="button" data-act="start">Start the shift</button><button type="button" data-act="levels">All levels</button></div></div>'
    );
  }

  function showLevels() {
    const all = E.LEVELS.concat([E.DAILY]);
    openPanel(
      '<header><p>Roll-off Rush</p><h2 id="panelTitle">Pick a board</h2></header>' +
      '<div class="body"><ul class="levels">' +
      all.map((l) => {
        const best = loadBest(l.id);
        return '<li><button type="button" data-act="level" data-level="' + l.id + '"><span><b>' + (l.number ? 'Level ' + l.number + ' · ' : '') + esc(l.name) + '</b><br><small>' +
          l.trucks + ' trucks · ' + l.jobs + ' calls</small></span><small>' + (best == null ? 'not played' : 'best ' + E.money(best)) + '</small></button></li>';
      }).join('') +
      '</ul><div class="btns"><button type="button" data-act="close">Back</button></div></div>'
    );
  }

  function cmpRow(label, mine, opt, fmt) {
    const max = Math.max(mine, opt, 1);
    return '<div class="row"><span>' + label + '</span><div class="pair">' +
      '<div class="you"><i style="width:' + (mine / max * 70).toFixed(1) + '%"></i>You ' + fmt(mine) + '</div>' +
      '<div class="opt"><i style="width:' + (opt / max * 70).toFixed(1) + '%"></i>Optimizer ' + fmt(opt) + '</div></div></div>';
  }

  function shareText() {
    const r = st.result;
    const url = location.href.split('#')[0] + '#' + st.levelId;
    return 'Roll-off Rush · ' + levelTitle() + ': I ran a ' + E.money(r.mine.profit) + ' day, ' + r.grade.pct +
      '% of the optimizer, with ' + r.mine.chains + ' chains. Think you can build a better board? ' + url;
  }

  function showResult() {
    const r = st.result;
    const n = (v) => String(Math.round(v));
    const next = st.level.number && st.level.number < E.LEVELS.length ? E.LEVELS[st.level.number].id : 'daily';
    const tips = r.tips.slice(0, 3);
    openPanel(
      '<header><p>' + esc(levelTitle()) + '</p><h2 id="panelTitle">' + esc(r.grade.name) + '</h2></header>' +
      '<div class="body">' +
      '<div class="score"><div class="you"><span>Your day</span><b>' + E.money(r.mine.profit) + '</b></div>' +
      '<div><span>Optimizer’s day</span><b>' + E.money(r.best.profit) + '</b></div></div>' +
      '<div class="meter" role="img" aria-label="' + r.grade.pct + ' percent of the optimizer"><i style="width:' + Math.max(0, Math.min(100, r.grade.pct)) + '%"></i></div>' +
      '<p>You made ' + r.grade.pct + '% of what the optimizer made from the same calls.</p>' +
      '<div class="cmp">' +
      cmpRow('Empty miles', r.mine.deadMiles, r.best.deadMiles, n) +
      cmpRow('Tip fees', r.mine.fees, r.best.fees, E.money) +
      cmpRow('Chains', r.mine.chains, r.best.chains, n) +
      cmpRow('Overtime', r.mine.overtimeMin, r.best.overtimeMin, (v) => n(v) + ' min') +
      cmpRow('Late arrivals', r.mine.lateCount, r.best.lateCount, n) +
      cmpRow('Missed calls', r.mine.missed.length, r.best.missed.length, n) +
      '</div>' +
      '<h2 style="color:var(--soft);font-size:15px">Where the money went</h2>' +
      (tips.length
        ? '<ul class="tips">' + tips.map((t) => '<li><b>' + esc(t.title) + ' · about ' + E.money(t.dollars) + '</b><small>' + esc(t.detail) + '</small></li>').join('') + '</ul>'
        : '<p>Nothing to coach: your board matched or beat the machine on every measure. Try the next one.</p>') +
      '<div class="btns">' +
      '<button class="primary" type="button" data-act="level" data-level="' + next + '">' + (next === 'daily' ? 'Today’s board' : 'Next level') + '</button>' +
      '<button type="button" data-act="opt">See the optimizer’s board</button>' +
      '<button type="button" data-act="level" data-level="' + st.levelId + '">Play again</button>' +
      '<button type="button" data-act="copy">Copy my result</button>' +
      '</div><p id="copyNote" style="margin-top:12px;font-size:14px;color:var(--soft)"></p></div>'
    );
  }

  function copyResult() {
    const text = shareText();
    const note = $('copyNote');
    const fallback = () => { note.textContent = text; };
    try {
      navigator.clipboard.writeText(text).then(() => { note.textContent = 'Copied. Paste it anywhere.'; }, fallback);
    } catch (e) { fallback(); }
  }

  // ---------- flow ----------

  function load(id) {
    closePanel();
    newGame(id || 'level-1');
    render();
    showIntro();
  }

  function startShift() {
    closePanel();
    st.phase = 'plan';
    render();
    startTimer();
  }

  // ---------- drag and drop (mouse and touch) ----------

  function clearMarks() {
    document.querySelectorAll('.drop-mark').forEach((m) => m.remove());
    document.querySelectorAll('.over').forEach((x) => x.classList.remove('over'));
  }

  function beginDrag() {
    const j = job(drag.id);
    drag.active = true;
    st.sel = null;
    const g = document.createElement('div');
    g.className = 'ghost';
    g.style.setProperty('--c', 'var(--' + j.type + ')');
    g.textContent = LETTER[j.type] + j.size + ' · ' + j.label;
    document.body.appendChild(g);
    drag.ghost = g;
    drag.el.classList.add('drag-src');
    document.body.classList.add('dragging');
    renderSelBar();
  }

  function moveDrag(x, y) {
    drag.ghost.style.left = x + 'px';
    drag.ghost.style.top = y + 'px';
    clearMarks();
    drag.target = null;
    const under = document.elementFromPoint(x, y);
    const lane = under && under.closest('.lane[data-ti]');
    if (lane) {
      const chips = [...lane.querySelectorAll('.chip')];
      let pos = chips.length;
      for (let k = 0; k < chips.length; k++) {
        const r = chips[k].getBoundingClientRect();
        if (y < r.top || (y <= r.bottom && x < r.left + r.width / 2)) { pos = k; break; }
      }
      const box = lane.querySelector('.chips');
      const hint = box.querySelector('.hint');
      if (hint) hint.remove();
      const mark = document.createElement('span');
      mark.className = 'drop-mark';
      if (chips[pos]) box.insertBefore(mark, chips[pos].previousElementSibling && chips[pos].previousElementSibling.classList.contains('link') ? chips[pos].previousElementSibling : chips[pos]);
      else box.appendChild(mark);
      lane.classList.add('over');
      drag.target = { ti: Number(lane.dataset.ti), pos };
    } else if (under && under.closest('.calls') && findOnBoard(drag.id)) {
      under.closest('.calls').classList.add('over');
      drag.target = { unassign: true };
    }
  }

  function endDrag(cancelled) {
    const d = drag;
    drag = null;
    clearMarks();
    d.ghost.remove();
    document.body.classList.remove('dragging');
    suppressClickUntil = performance.now() + 350;
    if (cancelled || !d.target) return render();
    st.sel = { jobId: d.id };
    if (d.target.unassign) unassign();
    else place(d.target.ti, d.target.pos);
  }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !st || st.phase !== 'plan' || st.view !== 'mine') return;
    const el = e.target.closest('[data-call],[data-chip],.pin.waiting');
    if (!el) return;
    const id = el.dataset.call || el.dataset.chip || el.dataset.job;
    if (!st.queue.includes(id) && !findOnBoard(id)) return;
    drag = { id, el, x: e.clientX, y: e.clientY, active: false };
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      beginDrag();
    }
    e.preventDefault();
    moveDrag(e.clientX, e.clientY);
  }, { passive: false });

  document.addEventListener('pointerup', () => {
    if (drag && drag.active) endDrag(false);
    else drag = null;
  });

  document.addEventListener('pointercancel', () => {
    if (drag && drag.active) endDrag(true);
    else drag = null;
  });

  // Point at a call card and its job lights up on the map.
  document.addEventListener('pointerover', (e) => {
    const c = e.target.closest('[data-call]');
    document.querySelectorAll('#map .pin.hl').forEach((p) => p.classList.remove('hl'));
    if (c) {
      const p = document.querySelector('#map .pin[data-job="' + c.dataset.call + '"]');
      if (p) p.classList.add('hl');
    }
  });

  // ---------- events ----------

  document.addEventListener('click', (e) => {
    if (performance.now() < suppressClickUntil) return;
    const t = e.target.closest('[data-act],[data-call],[data-chip],.slot,.pin');
    if (!t || !st) return;
    if (t.dataset.call) return select(t.dataset.call, 'queue');
    if (t.dataset.chip) {
      const j = job(t.dataset.chip);
      if (j.type !== 'D' && st.phase === 'plan' && st.view === 'mine') return toggleDump(j.id);
      return select(t.dataset.chip, 'lane');
    }
    if (t.classList.contains('slot')) return place(Number(t.dataset.t), Number(t.dataset.p));
    if (t.classList.contains('pin')) {
      const id = t.dataset.job;
      if (id && st.queue.includes(id)) select(id, 'map');
      return;
    }
    const act = t.dataset.act;
    if (act === 'start') startShift();
    else if (act === 'levels') showLevels();
    else if (act === 'close') { closePanel(); if (st.phase === 'intro') showIntro(); }
    else if (act === 'level') {
      const id = t.dataset.level;
      if (location.hash.slice(1) === id) load(id);
      else location.hash = id;
    }
    else if (act === 'dump') setDump(t.dataset.dump);
    else if (act === 'unassign') unassign();
    else if (act === 'cancel') { st.sel = null; render(); }
    else if (act === 'opt') { closePanel(); st.view = 'opt'; render(); }
    else if (act === 'mine') { st.view = 'mine'; render(); }
    else if (act === 'results') { st.view = 'mine'; render(); showResult(); }
    else if (act === 'copy') copyResult();
  });

  $('runBtn').addEventListener('click', () => {
    if (st.phase === 'run') finishRun();
    else if (st.phase === 'result') { st.view = 'mine'; render(); showResult(); }
    else if (st.phase === 'plan' && !allIn() && !st.queue.length) nextCallNow();
    else if (st.phase === 'plan') startRun();
  });
  $('undoBtn').addEventListener('click', undo);
  $('levelsBtn').addEventListener('click', showLevels);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !st) return;
    if (!$('overlay').hidden && st.phase !== 'intro') closePanel();
    else if (st.sel) { st.sel = null; render(); }
  });
  addEventListener('hashchange', () => load(location.hash.slice(1)));

  // Keep a shift in progress if the page reloads under the player.
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) {
    hot.snapshot(() => st && st.phase === 'plan'
      ? { levelId: st.levelId, elapsed: st.elapsed, arrived: st.arrived, routes: st.routes, queue: st.queue, missed: st.missed, holdUntil: st.holdUntil }
      : {});
  }

  function boot(data) {
    const id = location.hash.slice(1);
    if (data && data.levelId && (!id || id === data.levelId)) {
      newGame(data.levelId);
      Object.assign(st, {
        phase: 'plan', elapsed: data.elapsed, arrived: data.arrived, routes: data.routes,
        queue: data.queue, missed: data.missed, holdUntil: data.holdUntil,
      });
      render();
      startTimer();
      return;
    }
    load(id);
  }

  if (hot && hot.ready) hot.ready(boot);
  else boot((hot && hot.data) || {});
}
