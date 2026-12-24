/*
 * Roll-off Rush — the playable board. All the dispatch rules live in engine.js;
 * this file only draws the map, the call queue and the truck lanes, and turns
 * taps into moves.
 */
{
  const E = window.DispatchEngine;
  const P = window.DispatchProgress;
  const Card = window.DispatchCard;
  const Builder = window.DispatchBuilder;
  const S = 10; // svg units per mile
  const T0 = E.RULES.shiftStart;
  const SPAN = 11 * 60; // lanes show 7am to 6pm
  const TRUCK = ['--t0', '--t1', '--t2'];
  const LETTER = { D: 'D', P: 'F', E: 'S', R: 'DR' };
  const $ = (id) => document.getElementById(id);
  // a long swap is a swap with a can shuffle on site; it gets its own name and letters
  const letterOf = (j) => (j.long ? 'LS' : LETTER[j.type]);
  const nameOf = (j) => (j.long ? 'Long swap' : E.TYPE_NAMES[j.type]);
  const helpOf = (j) => (j.long ? E.LONG_SWAP_HELP : E.TYPE_HELP[j.type]);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const today = () => P.dayNumber(new Date());
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const starsHtml = (n) => '<span class="stars" role="img" aria-label="' + n + ' of 3 stars">' + '★'.repeat(n) + '<i>' + '★'.repeat(3 - n) + '</i></span>';
  const starsText = (n) => '★'.repeat(n) + '☆'.repeat(3 - n);

  let st = null;
  let ticker = null;
  let anim = null;
  let toastTimer = null;
  let drag = null; // pointer drag in progress
  let suppressClickUntil = 0;
  const EDGE = 64; // px from the screen edge where a drag starts scrolling
  const EDGE_DWELL = 200; // ms a drag must stay there first
  const SCROLL_SPEED = 500; // px per second

  // ---------- state ----------

  const isCustom = (id) => id.startsWith('b=');

  function levelFor(id) {
    if (id === 'daily') return Object.assign({}, E.DAILY, { seed: E.dailySeed() });
    if (isCustom(id)) return E.customLevel(E.decodeBoard(id.slice(2))); // throws if the link is damaged
    return E.LEVELS.find((l) => l.id === id) || E.LEVELS[0];
  }

  // 'live': calls ring in and hang up if they wait. 'orders': the whole day's work orders up front, no clock.
  function loadPace() {
    try { return localStorage.getItem('rolloff-rush:pace') === 'orders' ? 'orders' : 'live'; } catch (e) { return 'live'; }
  }

  function savePace(pace) {
    try { localStorage.setItem('rolloff-rush:pace', pace); } catch (e) { /* private mode: the choice lasts this visit */ }
  }

  function newGame(levelId) {
    const level = levelFor(levelId);
    const scn = E.makeScenario(level);
    stopTimers();
    st = {
      levelId: level.id, level, scn, pace: loadPace(),
      phase: 'intro', elapsed: 0, arrived: 0,
      routes: Array.from({ length: scn.trucks }, () => []),
      queue: [], missed: [], holdUntil: {},
      coach: level.id === 'level-1' && loadBest('level-1') == null, // walk a new player through one call
      sel: null, history: [], result: null, view: 'mine', runClock: null,
      day: today(), par: null, goalStars: 0,
    };
    drawScenery();
  }

  // The optimizer's day on this board: the target the stars are measured against.
  function par() {
    if (!st.par) {
      const opt = E.optimize(st.scn);
      st.par = { opt, best: E.scorePlan(st.scn, opt) };
    }
    return st.par;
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
    if (!st || st.phase !== 'plan' || st.pace === 'orders' || document.hidden || !$('overlay').hidden) return;
    if (st.coach && st.queue.length) return; // the clock waits for a new player's first move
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
    if (st.sel) showLanes();
  }

  // Scroll just far enough to see the trucks above the selection bar.
  function showLanes() {
    const lanes = $('lanes').getBoundingClientRect();
    const hidden = lanes.bottom + $('selBar').offsetHeight + 16 - innerHeight;
    const by = Math.min(hidden, lanes.top - 8);
    if (by > 0) scrollBy({ top: by, behavior: reduced ? 'auto' : 'smooth' });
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
    const firstEver = st.coach;
    st.coach = false;
    const sim = E.simulateTruck(st.scn, st.routes[ti]);
    const stop = sim.stops.find((s) => s.kind === 'job' && s.jobId === id);
    const after = st.routes[ti][pos + 1] && sim.stops.find((s) => s.kind === 'job' && s.jobId === st.routes[ti][pos + 1].jobId);
    if ((stop && stop.chained) || (after && after.chained)) toast('Chain! The dumped can goes straight to the next job', 'good');
    else if (stop && stop.late) toast('That arrival is late for its window', 'bad');
    else if (firstEver) toast('That’s it. More calls are on the way', 'good');
    render();
  }

  // Changes where a pickup or swap dumps, and says what that did to the day.
  function setDump(dumpId) {
    const at = st.sel && findOnBoard(st.sel.jobId);
    if (!at) return;
    const route = st.routes[at.ti];
    if (route[at.pos].dump === dumpId) return;
    const before = E.simulateTruck(st.scn, route).profit;
    pushHistory();
    route[at.pos].dump = dumpId;
    const d = E.dumpById(dumpId);
    const delta = E.simulateTruck(st.scn, route).profit - before;
    render();
    toast('Now dumping at ' + d.short + ' $' + d.fee + ' · day ' + (delta >= 0 ? '+' : '') + E.money(delta), delta >= 0 ? 'good' : 'bad');
  }

  // Runs a swap as a swap or as a dump and return: the dispatcher's call, priced for the day.
  function setRun(dr) {
    const at = st.sel && findOnBoard(st.sel.jobId);
    if (!at || job(st.sel.jobId).type !== 'E') return;
    const route = st.routes[at.ti];
    if (!!route[at.pos].dr === dr) return;
    const before = E.simulateTruck(st.scn, route).profit;
    pushHistory();
    if (dr) route[at.pos].dr = true; else delete route[at.pos].dr;
    const delta = E.simulateTruck(st.scn, route).profit - before;
    render();
    toast((dr ? 'Running it as a dump & return' : 'Running it as a swap') + ' · day ' + (delta >= 0 ? '+' : '') + E.money(delta), delta >= 0 ? 'good' : 'bad');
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
    const { opt, best } = par();
    const grade = E.grade(mine.profit, best.profit);
    const stars = P.stars(grade.pct);
    const before = career();
    const prev = before.boards.find((b) => b.id === st.levelId);
    progress = P.record(progress, {
      boardId: st.levelId, daily: st.levelId === 'daily', custom: !!st.level.custom, day: st.day,
      pct: grade.pct, profit: mine.profit, jobs: st.scn.jobs.length - mine.missed.length, chains: mine.chains,
    });
    saveProgress();
    const after = career();
    st.result = {
      mine, opt, best, tips: E.explain(st.scn, mine, best), grade, stars,
      next: stars < 3 ? P.nextStar(mine.profit, best.profit) : null,
      newStars: after.stars - before.stars,
      promoted: after.rank !== before.rank ? after.rank : null,
      prevBest: prev && prev.played ? prev.pct : null,
      streak: after.streak,
    };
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
    if ($('map').getBoundingClientRect().top < 0) scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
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
    return 'rolloff-rush:best:' + (id === 'daily' ? 'daily:' + E.dailySeed() : id) + (loadPace() === 'orders' ? ':orders' : '');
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

  // Stars, streak and totals: one small record, kept in memory when storage is off.
  const PROGRESS_KEY = 'rolloff-rush:progress';

  function loadProgress() {
    let raw = null;
    try { raw = localStorage.getItem(PROGRESS_KEY); } catch (e) { /* private mode: progress lasts this visit */ }
    if (raw) {
      const p = JSON.parse(raw);
      if (p && p.v === 1) return p;
    }
    return importBests();
  }

  function saveProgress() {
    try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress)); } catch (e) { /* private mode: progress lasts this visit */ }
  }

  // Players from before stars existed have a best profit per level. Grade those so their stars are waiting.
  function importBests() {
    let p = P.empty();
    for (const l of E.LEVELS) {
      let best = null;
      for (const pace of ['', ':orders']) {
        let v = null;
        try { v = localStorage.getItem('rolloff-rush:best:' + l.id + pace); } catch (e) { /* private mode: nothing to bring over */ }
        if (v != null && (best == null || Number(v) > best)) best = Number(v);
      }
      if (best == null) continue;
      const scn = E.makeScenario(l);
      const top = E.scorePlan(scn, E.optimize(scn)).profit;
      p = P.record(p, { boardId: l.id, daily: false, day: today(), pct: E.grade(best, top).pct, profit: best, jobs: 0, chains: 0 });
    }
    p.totals = P.empty().totals; // the old scores carry no counts of days or jobs
    return p;
  }

  let progress = loadProgress();
  saveProgress();

  function career() { return P.career(progress, E.LEVELS.map((l) => l.id), today()); }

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
    const shown = st.phase === 'plan' || st.phase === 'intro' ? st.scn.jobs.slice(0, st.arrived) : st.scn.jobs;
    const pins = shown.map((j) => {
      const ti = onTruck[j.id];
      const at = ' transform="translate(' + j.x * S + ' ' + j.y * S + ')">';
      const title = '<title>' + esc(nameOf(j) + ' ' + j.size + 'yd, ' + E.areaName(j) + ', ' + j.label + (j.win ? ', ' + j.win.label : '') +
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
        '<text y="2.1" font-size="' + (letterOf(j).length > 1 ? 4.4 : 5.6) + '" font-weight="800" fill="#fff" text-anchor="middle">' + letterOf(j) + j.size + '</text>' +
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
    const selAt = selId && findOnBoard(selId);
    const lanes = routes.map((r, ti) => {
      const sim = sims[ti];
      const stops = {};
      sim.stops.filter((s) => s.kind === 'job').forEach((s) => { stops[s.jobId] = s; });
      const here = (pos) => selAt && selAt.ti === ti && (pos === selAt.pos || pos === selAt.pos + 1);
      const slot = (pos) => (!readOnly && st.sel && !here(pos)
        ? '<button class="slot" type="button" data-t="' + ti + '" data-p="' + pos + '" aria-label="Put it on truck ' + (ti + 1) + ' at stop ' + (pos + 1) + '" title="Move it here">+</button>'
        : '');
      let chips = '';
      r.forEach((it, k) => {
        const j = job(it.jobId);
        const s = stops[it.jobId];
        chips += slot(k);
        if (s.chained) chips += '<span class="link" title="Chained: no yard trip">chain</span>';
        const sub = j.type === 'D' ? (j.win ? j.win.label : 'deliver')
          : (it.dr ? 'D&R ' : '') + 'to ' + E.dumpById(it.dump || sim.stops.find((x) => x.kind === 'dump' && x.jobId === j.id).dump).short;
        chips += '<button class="chip' + (s.late ? ' late' : '') + (selId === j.id ? ' sel' : '') + '" type="button" style="--c:var(--' + j.type + ')" data-chip="' + j.id + '"' +
          ' aria-label="' + esc(nameOf(j) + ' ' + j.size + ' yard' + (it.dr ? ', run as a dump and return' : '') + ', ' + j.label + (s.late ? ', late' : '')) + '">' +
          '<b>' + letterOf(j) + j.size + '</b><small>' + sub + (j.type !== 'D' && !readOnly ? ' ▾' : '') + (j.win && j.type !== 'D' ? ' · ' + j.win.label : '') + '</small></button>';
      });
      chips += slot(r.length);
      if (!r.length && !st.sel) chips = '<span class="hint">No jobs yet</span>';
      const add = !readOnly && st.sel && !(selAt && selAt.ti === ti)
        ? '<button class="lane-add" type="button" data-t="' + ti + '" data-p="' + r.length + '" aria-label="Put it at the end of truck ' + (ti + 1) + '"></button>'
        : '';
      const back = r.length ? 'back ' + E.clock(sim.end) : 'parked';
      const ot = sim.overtimeMin > 0 ? '<span class="ot">' + Math.round(sim.overtimeMin) + ' min overtime</span>' : '';
      const late = sim.late.length ? '<span class="ot">' + sim.late.length + ' late</span>' : '';
      return '<div class="lane' + (st.sel && !readOnly ? ' target' : '') + '" data-ti="' + ti + '" style="--c:var(' + TRUCK[ti] + ')">' +
        '<div class="lane-head"><b>Truck ' + (ti + 1) + '</b><span>' + r.length + (r.length === 1 ? ' job · ' : ' jobs · ') + back + ' · ' + Math.round(sim.miles) + ' mi</span>' + ot + late + '</div>' +
        '<div class="chips">' + chips + '</div>' + laneBar(sim) + add + '</div>';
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

  function renderCallsTitle() {
    const coaching = st.coach && st.phase === 'plan' && st.queue.length > 0;
    const orders = st.pace === 'orders';
    const text = !coaching ? (orders ? 'Today’s work orders. Tap one, then a truck. Or drag it.' : 'Tap a call, then a truck. Or drag it.')
      : st.sel ? 'Now tap a truck' : orders ? 'Tap a work order, or drag it to a truck' : 'Your first call! Tap it, or drag it to a truck';
    const el = $('callsTitle');
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('coach', coaching);
    $('queue').classList.toggle('coaching', coaching && !st.sel);
  }

  function renderQueue() {
    renderTally();
    renderCallsTitle();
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
        '<b>' + nameOf(j) + '</b>' +
        '<small>' + j.size + 'yd · ' + E.areaName(j) + '</small>' +
        '<small>' + (j.win ? '<span class="win">' + j.win.label + ' only</span>' : 'Any time') + ' · ' + esc(j.label) + '</small>' +
        (st.pace === 'live' ? '<span class="timer"><i></i></span>' : '') + '</button>';
    }).join('');
    renderTimers();
  }

  function renderTimers() {
    if (st.pace !== 'live') return;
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
    let h = '<p><b>' + nameOf(j) + ' ' + j.size + 'yd</b> · ' + E.areaName(j) + ' · ' + esc(j.label) + (j.win ? ' · ' + j.win.label + ' only' : '') +
      '<br><small>' + helpOf(j) + '</small></p>';
    if (!at) {
      h += '<p>Tap a truck to add it at the end, or a + to pick its spot.</p>';
    } else {
      if (j.type === 'E') {
        const route = st.routes[at.ti];
        const now = E.simulateTruck(st.scn, route).profit;
        const runBtn = (dr, label) => {
          const chosen = !!route[at.pos].dr === dr;
          let note = '<small>chosen</small>';
          if (!chosen) {
            const trial = route.map((it, k) => (k === at.pos ? Object.assign({}, it, { dr }) : it));
            const delta = Math.round(E.simulateTruck(st.scn, trial).profit - now);
            note = '<small class="' + (delta > 0 ? 'up' : delta < 0 ? 'down' : '') + '">' + (delta > 0 ? '+' : '') + E.money(delta) + ' for the day</small>';
          }
          return '<button type="button" class="dumpbtn" data-act="run" data-dr="' + dr + '" aria-pressed="' + chosen + '">' + label + note + '</button>';
        };
        h += '<div class="grp"><span>Run as</span>' + runBtn(false, j.long ? 'Long swap' : 'Swap') + runBtn(true, 'Dump & return') + '</div>';
      }
      if (j.type !== 'D') {
        const route = st.routes[at.ti];
        const cur = route[at.pos].dump;
        const now = E.simulateTruck(st.scn, route).profit;
        // what switching would do to the whole day, so the choice is about dollars, not just the tip fee
        const change = (d) => {
          const trial = route.map((it, k) => (k === at.pos ? Object.assign({}, it, { dump: d.id }) : it));
          const delta = Math.round(E.simulateTruck(st.scn, trial).profit - now);
          return '<small class="' + (delta > 0 ? 'up' : delta < 0 ? 'down' : '') + '">' + (delta > 0 ? '+' : '') + E.money(delta) + ' for the day</small>';
        };
        h += '<div class="grp"><span>Dump at</span>' + st.scn.dumps.map((d) => '<button type="button" class="dumpbtn" data-act="dump" data-dump="' + d.id + '" aria-pressed="' + (cur === d.id) + '">' +
          d.short + ' $' + d.fee + ' · ' + Math.round(E.roadMiles(j, d, E.RULES)) + ' mi' +
          (cur === d.id ? '<small>chosen</small>' : change(d)) + '</button>').join('') + '</div>';
      }
      const others = st.routes.map((r, ti) => ti).filter((ti) => ti !== at.ti);
      h += '<div class="grp"><span>Move</span>' +
        others.map((ti) => '<button type="button" data-act="move" data-t="' + ti + '">To truck ' + (ti + 1) + '</button>').join('') +
        '<button type="button" data-act="unassign">Off the trucks</button></div>' +
        '<p class="note">To change the order, tap a dashed + box on a truck.</p>';
    }
    h += '<button type="button" data-act="cancel" class="done">' + (at ? 'Done' : 'Cancel') + '</button>';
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
    $('profit').previousElementSibling.textContent = 'Projected profit';
    $('profit').textContent = E.money(score.profit);
    $('pauseBtn').disabled = st.phase !== 'plan' || st.pace !== 'live';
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

  // The star target, shown where the player decides whether the board is good enough to run.
  function renderGoal(score) {
    const el = $('goal');
    if (st.phase !== 'plan' || st.view !== 'mine') { el.hidden = true; return; }
    const best = par().best.profit;
    const n = P.stars(E.grade(score.profit, best).pct);
    const next = n < 3 ? P.nextStar(score.profit, best) : null;
    const text = !st.routes.some((r) => r.length) ? 'Three stars at ' + E.money(P.profitForStar(3, best)) + ' profit'
      : next ? E.money(next.dollars) + ' more for ' + ['the first star', 'two stars', 'three stars'][next.star - 1]
      : 'Three stars. Run it, or squeeze out more.';
    const html = starsHtml(n) + '<span>' + text + '</span>';
    if (el.innerHTML !== html) el.innerHTML = html;
    el.hidden = false;
    if (n > st.goalStars) {
      el.classList.remove('pop');
      void el.offsetWidth; // restart the animation
      el.classList.add('pop');
    }
    st.goalStars = n;
  }

  function render() {
    if (st.phase === 'build') return; // the builder draws the map and its own panel
    const routes = st.view === 'opt' && st.result ? st.result.opt.routes : st.routes;
    const sims = routes.map((r) => E.simulateTruck(st.scn, r));
    const score = st.view === 'opt' && st.result ? st.result.best : E.scorePlan(st.scn, { routes });
    drawMap(routes, sims);
    renderQueue();
    renderLanes(routes, sims, st.view === 'opt' || st.phase !== 'plan');
    renderSelBar();
    renderHeader(score);
    renderGoal(score);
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
    const first = $('panel').querySelector('.primary') || $('panel').querySelector('button');
    if (first) first.focus({ preventScroll: true });
    $('panel').scrollTop = 0;
  }

  function closePanel() { $('overlay').hidden = true; }

  function paceChoice() {
    const opt = (pace, title, text) => '<button type="button" class="pace" data-act="pace" data-pace="' + pace + '" aria-pressed="' + (st.pace === pace) + '">' +
      '<b>' + title + '</b><small>' + text + '</small></button>';
    return '<div class="paces" role="group" aria-label="How calls come in">' +
      opt('orders', 'Work orders', 'Every job for the day up front. No clock: plan at your own pace.') +
      opt('live', 'Live calls', 'Calls ring in through the day, and callers hang up if they wait too long.') +
      '</div>';
  }

  // Stars held on a board: a level's best day, or today's best on the daily board.
  function boardStars(id) {
    const c = career();
    if (id === 'daily') return P.stars(c.todayPct);
    const b = c.boards.find((x) => x.id === id);
    return b ? b.stars : 0; // a custom board keeps no record
  }

  function showIntro() {
    const orders = st.pace === 'orders';
    openPanel(
      '<header><p>' + (st.level.number ? 'Level ' + st.level.number : st.level.custom ? 'Custom board' : 'Today’s board') + '</p><h2 id="panelTitle">' + esc(st.level.name) + '</h2></header>' +
      '<div class="body"><p><b>' + esc(st.level.lesson) + '</b></p>' +
      '<p class="starline">' + starsHtml(boardStars(st.levelId)) + ' <span>One star at ' + P.STAR_AT[0] + '% of the optimizer’s profit, two at ' + P.STAR_AT[1] + '%, three at ' + P.STAR_AT[2] + '%.</span></p>' +
      paceChoice() +
      '<ol class="steps">' +
      '<li>Tap a job, then tap a truck. Or drag it there.</li>' +
      '<li>Each truck runs its jobs left to right. Tap a job on a truck to pick its dump, move it to another truck or take it off.</li>' +
      '<li>' + (orders ? 'Put every job on a truck' : 'Place every call before the caller hangs up') + ', run the day, and see if you beat the optimizer.</li>' +
      '</ol>' +
      '<p>' + st.scn.trucks + ' trucks, ' + st.scn.jobs.length + ' jobs. A truck costs $' + E.RULES.truckPerHour + ' an hour while it’s out, each mile $' + E.RULES.costPerMile.toFixed(2) + ', and overtime starts at 5pm.</p>' +
      '<div class="btns"><button class="primary" type="button" data-act="start">Start the shift</button><button type="button" data-act="guide">How to play</button><button type="button" data-act="levels">All levels</button></div></div>'
    );
  }

  // ---------- first-time walkthrough: the goal, the words, the board ----------

  function canIcon(type) {
    return '<svg class="can" viewBox="-8 -6 16 12" aria-hidden="true"><path d="M-7 -4.5 H7 L5.2 4.5 H-5.2z" fill="var(--' + type + ')"/></svg>';
  }

  const GUIDE = [
    () => '<header><p>How to play · 1 of 3</p><h2 id="panelTitle">You’re the dispatcher</h2></header>' +
      '<div class="body"><p>Roll-off jobs come in for the day. Your job is to put each one on a truck, in an order that keeps the trucks earning and off the empty roads.</p>' +
      '<p>Every job pays. Truck time ($' + E.RULES.truckPerHour + ' an hour for the driver and truck), miles, dump fees, overtime past 5pm and late arrivals cost. The number at the top is your projected profit for the day.</p>' +
      '<p>When you run the day, an optimizer plans the same jobs with the same trucks and shows you, in dollars, where your board won or lost. ' +
      'Get close to its profit and you earn up to three stars; stars move you up from new hire to lead dispatcher.</p>',
    () => '<header><p>How to play · 2 of 3</p><h2 id="panelTitle">The jobs</h2></header>' +
      '<div class="body"><ul class="terms">' +
      ['D', 'P', 'E', 'R'].map((t) => '<li>' + canIcon(t) + '<div><b>' + E.TYPE_NAMES[t] + '</b> <span class="tag">' + LETTER[t] + '</span><br><small>' + E.TYPE_HELP[t] + '</small></div></li>').join('') +
      '<li>' + canIcon('E') + '<div><b>Long swap</b> <span class="tag">LS</span><br><small>' + E.LONG_SWAP_HELP + '</small></div></li>' +
      '</ul><p><b>Swap or dump & return? Your call.</b> Tap a swap on a truck to run it as a dump & return. No empty to fetch, no shuffle, but two trips to the dump. Close to a dump, it often wins.</p>' +
      '<p><b>Chain it.</b> After a removal or swap is dumped, the truck has an empty can on it. Send it straight to a delivery or swap of the same size and you skip a trip back to the yard. Chains are where the money is.</p>' +
      '<p>Sizes are in yards: a D30 is a 30-yard delivery.</p>',
    () => '<header><p>How to play · 3 of 3</p><h2 id="panelTitle">Reading the board</h2></header>' +
      '<div class="body"><ul class="terms plain">' +
      '<li><div><b>The map.</b> Trucks start and end at the <b>Yard</b>, where the empty cans are. <b>Transfer</b> is close in but $' + E.dumpById('T').fee + ' a load. <b>County</b> is out east, $' + E.dumpById('C').fee + ' a load with a ' + E.dumpById('C').wait + ' minute line.</div></li>' +
      '<li><div><b>Each job</b> says what part of town it’s in and how far it is to each dump, so you can plan by area.</div></li>' +
      '<li><div><b>AM</b> jobs must be reached by noon, <b>PM</b> jobs not before noon. A late arrival costs $' + E.RULES.latePenalty + '.</div></li>' +
      '<li><div><b>Truck rows</b> run left to right through the day. The bar under each one shows driving, work and dump time from 7am; red is empty miles.</div></li>' +
      '</ul>',
  ];

  function showGuide(step) {
    const last = step === GUIDE.length - 1;
    openPanel(GUIDE[step]() +
      '<div class="btns"><button class="primary" type="button" data-act="' + (last ? 'guide-done' : 'guide-step') + '" data-step="' + (step + 1) + '">' + (last ? 'Got it' : 'Next') + '</button>' +
      (step ? '<button type="button" data-act="guide-step" data-step="' + (step - 1) + '">Back</button>' : '<button type="button" data-act="guide-done">Skip</button>') +
      '</div></div>');
  }

  function guideSeen() {
    try { return localStorage.getItem('rolloff-rush:guide') === 'seen'; } catch (e) { return false; }
  }

  function finishGuide() {
    try { localStorage.setItem('rolloff-rush:guide', 'seen'); } catch (e) { /* private mode: shown again next visit */ }
    if (st.phase === 'intro') showIntro();
    else closePanel();
  }

  function showPause() {
    openPanel(
      '<header><p>' + esc(levelTitle()) + '</p><h2 id="panelTitle">Paused</h2></header>' +
      '<div class="body"><p>The clock is stopped. Nobody hangs up while you’re away.</p>' +
      '<div class="btns"><button class="primary" type="button" data-act="close">Resume</button><button type="button" data-act="guide">How to play</button><button type="button" data-act="levels">All levels</button></div></div>'
    );
  }

  function showLevels() {
    const all = E.LEVELS.concat([E.DAILY]);
    const c = career();
    openPanel(
      '<header><p>' + esc(c.rank) + ' · ' + c.stars + ' of ' + c.maxStars + ' stars' + (c.streak > 1 ? ' · ' + c.streak + '-day daily streak' : '') + '</p><h2 id="panelTitle">Pick a board</h2></header>' +
      '<div class="body"><ul class="levels">' +
      all.map((l) => {
        const best = loadBest(l.id);
        return '<li><button type="button" data-act="level" data-level="' + l.id + '"><span><b>' + (l.number ? 'Level ' + l.number + ' · ' : '') + esc(l.name) + '</b><br><small>' +
          l.trucks + ' trucks · ' + l.jobs + ' calls</small></span><span class="held">' + starsHtml(boardStars(l.id)) + '<br><small>' +
          (best == null ? (l.id === 'daily' ? 'new every day' : 'not played') : 'best ' + E.money(best)) + '</small></span></button></li>';
      }).join('') +
      '</ul>' + (c.nextRank ? '<p class="nextrank">' + plural(c.nextRank.stars, 'more star') + ' to ' + esc(c.nextRank.name) + '.</p>' : '') +
      '<div class="btns"><button type="button" data-act="close">Back</button><button type="button" data-act="build">Build a board</button><button type="button" data-act="card">My dispatcher card</button><button type="button" data-act="guide">How to play</button></div></div>'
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
    const when = st.levelId === 'daily' ? ' · ' + new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
    return 'Roll-off Rush · ' + levelTitle() + (st.level.custom ? ' (custom board)' : '') + when + ' ' + starsText(r.stars) + '\n' +
      'I ran a ' + E.money(r.mine.profit) + ' day, ' + r.grade.pct + '% of the optimizer' + (st.pace === 'orders' ? ' (work orders)' : '') +
      ', with ' + plural(r.mine.chains, 'chain') + (st.levelId === 'daily' && r.streak > 1 ? ' · ' + r.streak + '-day streak' : '') + '.\n' +
      (st.level.custom ? 'Can you beat me on this board? ' : 'Think you can build a better board? ') + url;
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
      '<div class="earned">' + starsHtml(r.stars) + '<ul>' + earnedNotes(r).map((t) => '<li>' + t + '</li>').join('') + '</ul></div>' +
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
      (st.level.custom
        ? '<button class="primary" type="button" data-act="copy">' + (canShareText() ? 'Share my result and the board' : 'Copy my result and the link') + '</button>' +
          '<button type="button" data-act="remix">Remix this board</button>' +
          '<button type="button" data-act="build-new">Build my own</button>'
        : '<button class="primary" type="button" data-act="level" data-level="' + next + '">' + (next === 'daily' ? 'Today’s board' : 'Next level') + '</button>') +
      '<button type="button" data-act="opt">See the optimizer’s board</button>' +
      '<button type="button" data-act="level" data-level="' + st.levelId + '">Play again</button>' +
      (st.level.custom ? '' : '<button type="button" data-act="copy">' + (canShareText() ? 'Share my result' : 'Copy my result') + '</button>') +
      '<button type="button" data-act="card">My dispatcher card</button>' +
      '</div><p id="copyNote" class="fine"></p></div>'
    );
  }

  // What this day did for the player's progress, most exciting first.
  function earnedNotes(r) {
    const notes = [];
    if (r.promoted) notes.push('<b>Promoted to ' + esc(r.promoted) + '.</b>');
    if (st.level.custom) notes.push('A custom board: the stars are for bragging, not for rank.');
    if (r.newStars > 0) notes.push('<b>' + plural(r.newStars, 'new star') + '</b> on this board.');
    else if (r.prevBest != null && r.prevBest > r.grade.pct) notes.push('Your best here is still ' + r.prevBest + '%.');
    if (r.next) notes.push(E.money(r.next.dollars) + ' more would have earned ' + ['the first star', 'the second star', 'the third star'][r.next.star - 1] + '.');
    if (st.levelId === 'daily') notes.push(r.streak > 1 ? 'Daily streak: ' + r.streak + ' days in a row.' : 'Come back tomorrow to start a daily streak.');
    if (!notes.length) notes.push('Three stars. Nothing left to earn on this board.');
    return notes;
  }

  // On a phone the share sheet is the natural way out; on a desk, the clipboard is.
  function canShareText() {
    return !!navigator.share && matchMedia('(pointer: coarse)').matches;
  }

  function copyText(text, note) {
    const fallback = () => { note.textContent = text; };
    try {
      navigator.clipboard.writeText(text).then(() => { note.textContent = 'Copied. Paste it anywhere.'; }, fallback);
    } catch (e) { fallback(); }
  }

  function shareOrCopy(text) {
    const note = $('copyNote');
    if (!canShareText()) return copyText(text, note);
    navigator.share({ text }).catch((e) => { if (e.name !== 'AbortError') copyText(text, note); });
  }

  // ---------- the dispatcher card: progress as a picture to post ----------

  function siteUrl() { return location.href.split('#')[0]; }

  function cardData() {
    const c = career();
    const facts = [];
    if (c.streak > 1) facts.push(c.streak + '-day daily streak');
    if (c.beaten) facts.push('Matched the optimizer on ' + plural(c.beaten, 'board'));
    if (c.totals.chains) facts.push(plural(c.totals.chains, 'chain') + ' built');
    if (c.totals.jobs) facts.push(plural(c.totals.jobs, 'job') + ' dispatched');
    if (!facts.length) facts.push('First shift still ahead');
    const rows = E.LEVELS.map((l, i) => ({
      name: 'Level ' + l.number + ' · ' + l.name,
      note: c.boards[i].played ? c.boards[i].pct + '% of the optimizer' : 'Not played yet',
      stars: c.boards[i].stars,
    }));
    rows.push({
      name: E.DAILY.name,
      note: c.daily.plays ? 'Best ' + c.daily.bestPct + '% · longest streak ' + plural(c.daily.bestStreak, 'day') : 'Not played yet',
      stars: P.stars(c.daily.bestPct),
    });
    const canonical = document.querySelector('link[rel=canonical]');
    return {
      rank: c.rank, stars: c.stars, maxStars: c.maxStars, facts, rows,
      host: new URL(canonical ? canonical.href : siteUrl()).host,
      alt: 'Dispatcher card: ' + c.rank + ', ' + c.stars + ' of ' + c.maxStars + ' stars. ' + rows.map((r) => r.name + ', ' + plural(r.stars, 'star')).join('. ') + '.',
      text: 'I’m a ' + c.rank + ' on Roll-off Rush: ' + c.stars + ' of ' + c.maxStars + ' stars' +
        (c.streak > 1 ? ', ' + c.streak + '-day daily streak' : '') + (c.beaten ? ', matched the optimizer on ' + plural(c.beaten, 'board') : '') +
        '. It’s a free roll-off dispatch game. Think you can build a better board? ' + siteUrl(),
    };
  }

  let cardFile = null; // made when the panel opens, so the share button can use it straight away
  const CARD_NAME = 'rolloff-rush-dispatcher-card.png';

  function canShareFiles() {
    try { return !!navigator.canShare && navigator.canShare({ files: [new File([''], CARD_NAME, { type: 'image/png' })] }); } catch (e) { return false; }
  }

  function showCard() {
    const data = cardData();
    const c = career();
    cardFile = null;
    openPanel(
      '<header><p>Roll-off Rush</p><h2 id="panelTitle">Your dispatcher card</h2></header>' +
      '<div class="body"><canvas id="cardCanvas" class="cardimg" width="' + Card.W + '" height="' + Card.H + '" role="img" aria-label="' + esc(data.alt) + '"></canvas>' +
      '<p>' + (c.nextRank ? plural(c.nextRank.stars, 'more star') + ' to ' + esc(c.nextRank.name) + '. ' : 'Every star earned. ') +
      'Post it and dare your crew to build a better board.</p>' +
      '<div class="btns">' +
      (canShareFiles() ? '<button class="primary" type="button" data-act="card-share">Share</button>' : '') +
      '<button type="button"' + (canShareFiles() ? '' : ' class="primary"') + ' data-act="card-save">Download image</button>' +
      '<button type="button" data-act="card-copy">Copy text</button>' +
      '<button type="button" data-act="card-back">Back</button>' +
      '</div><p id="copyNote" class="fine"></p>' +
      '<p class="fine">Drawn in your browser from scores kept in your browser. Nothing is uploaded unless you share it.</p></div>'
    );
    const fail = (e) => { $('copyNote').textContent = 'The card could not be made: ' + e.message; };
    Card.fontsReady().then(() => {
      const canvas = $('cardCanvas');
      if (!canvas) return null; // the panel was closed while the font loaded
      Card.draw(canvas, data);
      return Card.toBlob(canvas);
    }).then((blob) => { if (blob) cardFile = new File([blob], CARD_NAME, { type: 'image/png' }); }).catch(fail);
  }

  function cardNotReady() {
    if (cardFile) return false;
    $('copyNote').textContent = 'The card is still being drawn. Try again in a moment.';
    return true;
  }

  function shareCard() {
    if (cardNotReady()) return;
    navigator.share({ files: [cardFile], text: cardData().text })
      .catch((e) => { if (e.name !== 'AbortError') $('copyNote').textContent = 'Sharing did not work here (' + e.message + '). Download the image instead.'; });
  }

  function saveCard() {
    if (cardNotReady()) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(cardFile);
    a.download = CARD_NAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    $('copyNote').textContent = 'Saved as ' + CARD_NAME + '.';
  }

  // ---------- flow ----------

  // ---------- the board builder ----------

  function clearDraft() {
    try { localStorage.removeItem('rolloff-rush:draft'); } catch (e) { /* private mode: there was no draft */ }
  }

  function showBadLink(what, e) {
    openPanel(
      '<header><p>Roll-off Rush</p><h2 id="panelTitle">That link didn’t work</h2></header>' +
      '<div class="body"><p>' + what + ' Ask whoever sent it to copy the whole link again.</p>' +
      '<p class="fine">' + esc(e.message) + '</p>' +
      '<div class="btns"><button class="primary" type="button" data-act="home">Play Level 1</button><button type="button" data-act="build">Build a board</button></div></div>'
    );
  }

  function setBuilding(on) {
    document.body.classList.toggle('building', on);
    $('playSide').hidden = on;
    $('builder').hidden = !on;
    if (!on) Builder.close();
  }

  function openBuilder(code) {
    newGame('level-1'); // a parked board behind the builder, so the page always has one
    st.phase = 'build';
    setBuilding(true);
    $('levelName').textContent = 'Board builder';
    $('callCount').previousElementSibling.textContent = 'Jobs';
    $('profit').previousElementSibling.textContent = 'Optimizer’s day';
    $('pauseBtn').disabled = true;
    $('undoBtn').disabled = true;
    const opts = {
      code, scenery: sceneryHtml, toast,
      onPlay: (c) => { location.hash = 'b=' + c; },
      onLink: (c, note) => copyText(siteUrl() + '#b=' + c, note),
      onCount: (n) => { $('callCount').textContent = n + ' of ' + E.BOARD_LIMITS.jobs; },
      onPar: (profit) => { $('profit').textContent = profit == null ? '—' : E.money(profit); },
    };
    try { Builder.open(opts); } catch (e) {
      Builder.open(Object.assign({}, opts, { code: null }));
      showBadLink('The board in that link can’t be opened to remix.', e);
    }
  }

  function load(id) {
    closePanel();
    if (id === 'build' || id.startsWith('build=')) return openBuilder(id.slice(6) || null);
    setBuilding(false);
    try { newGame(id || 'level-1'); } catch (e) {
      if (!isCustom(id)) throw e;
      newGame('level-1');
      render();
      return showBadLink('The board in that link can’t be read.', e);
    }
    render();
    if (guideSeen()) showIntro();
    else showGuide(0);
  }

  function startShift() {
    closePanel();
    st.phase = 'plan';
    if (st.pace === 'orders') {
      while (!allIn()) arrive();
      st.dirty = false;
    }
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
    g.textContent = letterOf(j) + j.size + ' · ' + j.label;
    document.body.appendChild(g);
    drag.ghost = g;
    drag.el.classList.add('drag-src');
    document.body.classList.add('dragging');
    renderSelBar();
    requestAnimationFrame(autoScroll);
  }

  // Which way a held drag should scroll the page: 1 down, -1 up, 0 not at all.
  function scrollDirection() {
    const lanes = [...document.querySelectorAll('.lane')].map((l) => l.getBoundingClientRect());
    // Over a truck that is fully on screen, only the very edge scrolls, so it stays put for the drop.
    const overWholeLane = lanes.some((r) => r.top >= 0 && r.bottom <= innerHeight && drag.py >= r.top && drag.py <= r.bottom);
    const edge = overWholeLane ? 12 : EDGE;
    if (drag.py > innerHeight - edge) return lanes[lanes.length - 1].bottom > innerHeight - 8 ? 1 : 0;
    if (drag.py < edge) {
      const calls = document.querySelector('.calls').getBoundingClientRect();
      return lanes[0].top < 0 || (findOnBoard(drag.id) && calls.top < 0) ? -1 : 0;
    }
    return 0;
  }

  // Holding a drag near the top or bottom of the screen scrolls the page.
  function autoScroll(now) {
    if (!drag || !drag.active) return;
    const dir = scrollDirection();
    if (!dir) drag.edgeSince = null;
    else if (drag.edgeSince == null) drag.edgeSince = now;
    else if (now - drag.edgeSince > EDGE_DWELL) {
      scrollBy(0, dir * SCROLL_SPEED * Math.min(50, now - drag.lastFrame) / 1000);
      moveDrag(drag.px, drag.py);
    }
    drag.lastFrame = now;
    requestAnimationFrame(autoScroll);
  }

  function moveDrag(x, y) {
    drag.px = x;
    drag.py = y;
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
    // a finger wobbles more than a mouse, so a tap gets more slack before it becomes a drag
    const touch = e.pointerType !== 'mouse';
    drag = {
      id, el, x: e.clientX, y: e.clientY, active: false,
      slack: touch ? 10 : 6,
      swipes: touch && getComputedStyle(el).touchAction === 'pan-x', // in the phone's sideways call row
    };
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.active) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) < drag.slack) return;
      if (drag.swipes && Math.abs(dx) > Math.abs(dy)) { drag = null; return; } // browsing the row, not dragging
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
    const t = e.target.closest('[data-act],[data-call],[data-chip],.slot,.lane-add,.pin');
    if (!t || !st) return;
    if (t.dataset.call) return select(t.dataset.call, 'queue');
    if (t.dataset.chip) return select(t.dataset.chip, 'lane');
    if (t.classList.contains('slot') || t.classList.contains('lane-add')) return place(Number(t.dataset.t), Number(t.dataset.p));
    if (t.classList.contains('pin')) {
      const id = t.dataset.job;
      if (id && st.queue.includes(id)) select(id, 'map');
      return;
    }
    const act = t.dataset.act;
    if (act === 'start') startShift();
    else if (act === 'pace') { st.pace = t.dataset.pace; savePace(st.pace); showIntro(); }
    else if (act === 'guide') showGuide(0);
    else if (act === 'guide-step') showGuide(Number(t.dataset.step));
    else if (act === 'guide-done') finishGuide();
    else if (act === 'levels') showLevels();
    else if (act === 'close') { closePanel(); if (st.phase === 'intro') showIntro(); }
    else if (act === 'level') {
      const id = t.dataset.level;
      if (location.hash.slice(1) === id) load(id);
      else location.hash = id;
    }
    else if (act === 'dump') setDump(t.dataset.dump);
    else if (act === 'run') setRun(t.dataset.dr === 'true');
    else if (act === 'move') place(Number(t.dataset.t), st.routes[t.dataset.t].length);
    else if (act === 'unassign') unassign();
    else if (act === 'cancel') { st.sel = null; render(); }
    else if (act === 'opt') { closePanel(); st.view = 'opt'; render(); }
    else if (act === 'mine') { st.view = 'mine'; render(); }
    else if (act === 'results') { st.view = 'mine'; render(); showResult(); }
    else if (act === 'copy') shareOrCopy(shareText());
    else if (act === 'card') showCard();
    else if (act === 'build') location.hash = 'build';
    else if (act === 'build-new') { Builder.close(); clearDraft(); location.hash = 'build'; }
    else if (act === 'remix') location.hash = 'build=' + st.levelId.slice(2);
    else if (act === 'card-share') shareCard();
    else if (act === 'card-save') saveCard();
    else if (act === 'card-copy') copyText(cardData().text, $('copyNote'));
    else if (act === 'card-back') { if (st.phase === 'result') showResult(); else showLevels(); }
    else if (act === 'home') location.hash = 'level-1';
  });

  $('runBtn').addEventListener('click', () => {
    if (st.phase === 'run') finishRun();
    else if (st.phase === 'result') { st.view = 'mine'; render(); showResult(); }
    else if (st.phase === 'plan' && !allIn() && !st.queue.length) nextCallNow();
    else if (st.phase === 'plan') startRun();
  });
  $('pauseBtn').addEventListener('click', showPause);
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
      ? { levelId: st.levelId, pace: st.pace, elapsed: st.elapsed, arrived: st.arrived, routes: st.routes, queue: st.queue, missed: st.missed, holdUntil: st.holdUntil }
      : {});
  }

  function boot(data) {
    const id = location.hash.slice(1);
    if (data && data.levelId && (!id || id === data.levelId)) {
      newGame(data.levelId);
      Object.assign(st, {
        phase: 'plan', coach: false, pace: data.pace || 'live', elapsed: data.elapsed, arrived: data.arrived, routes: data.routes,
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
