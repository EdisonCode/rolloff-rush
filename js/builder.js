/*
 * Roll-off Rush — the board builder. A player drops jobs on the map, picks the
 * trucks, and gets a link that carries the whole board. Nothing is stored on a
 * server: the board is the link (see encodeBoard in engine.js).
 *
 * game.js owns the page; it calls open() with the map scenery and what to do
 * when the player wants to play the board.
 */
{
  const E = window.DispatchEngine;
  const S = 10; // svg units per mile, as on the play board
  const DRAFT_KEY = 'rolloff-rush:draft';
  const KINDS = [
    { key: 'D', type: 'D', long: false, name: 'Delivery' },
    { key: 'P', type: 'P', long: false, name: 'Removal' },
    { key: 'E', type: 'E', long: false, name: 'Swap' },
    { key: 'L', type: 'E', long: true, name: 'Long swap' },
    { key: 'R', type: 'R', long: false, name: 'Dump & return' },
  ];
  const LETTER = { D: 'D', P: 'F', E: 'S', L: 'LS', R: 'DR' };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const kindOf = (j) => (j.long ? 'L' : j.type);

  let b = null; // { opts, board, brush, sel, checkTimer }

  function loadDraft() {
    let code = null;
    try { code = localStorage.getItem(DRAFT_KEY); } catch (e) { /* private mode: no draft kept */ }
    if (!code) return null;
    try { return E.decodeBoard(code); } catch (e) {
      console.warn('Roll-off Rush: the saved builder draft could not be read and was dropped.', e);
      return null;
    }
  }

  function saveDraft() {
    try {
      if (b.board.jobs.length) localStorage.setItem(DRAFT_KEY, E.encodeBoard(b.board));
      else localStorage.removeItem(DRAFT_KEY);
    } catch (e) { /* private mode: the draft lasts this visit */ }
  }

  // ---------- drawing ----------

  function drawMap() {
    const pins = b.board.jobs.map((j, i) => {
      const letters = LETTER[kindOf(j)] + j.size;
      return '<g class="pin bpin' + (b.sel === i ? ' sel' : '') + '" data-bjob="' + i + '" transform="translate(' + j.x * S + ' ' + j.y * S + ')">' +
        '<title>' + esc(describe(j)) + '</title>' +
        '<circle r="9" fill="transparent"/>' +
        '<path class="can" d="M-7 -4.5 H7 L5.2 4.5 H-5.2z" fill="var(--' + j.type + ')" stroke="var(--card)" stroke-width=".8"/>' +
        '<text y="2.1" font-size="' + (letters.length > 3 ? 4.4 : 5.6) + '" font-weight="800" fill="#fff" text-anchor="middle">' + letters + '</text>' +
        (j.win ? '<text y="11" font-size="5" font-weight="800" text-anchor="middle" fill="var(--ink)" paint-order="stroke" stroke="var(--land)" stroke-width="2.5">' + j.win + '</text>' : '') +
        '</g>';
    }).join('');
    $('map').innerHTML = b.opts.scenery + pins;
  }

  function describe(j) {
    return KINDS.find((k) => k.key === kindOf(j)).name + ' ' + j.size + 'yd, ' + E.areaName(j) + (j.win ? ', ' + j.win + ' only' : ', any time');
  }

  function choices(label, group, items, current) {
    return '<div class="grp" role="group" aria-label="' + label + '"><span>' + label + '</span>' +
      items.map((it) => '<button type="button" data-b="' + group + '" data-v="' + it.v + '" aria-pressed="' + (it.v === current) + '">' + it.text + '</button>').join('') + '</div>';
  }

  function drawPanel() {
    const editing = b.sel != null ? b.board.jobs[b.sel] : null;
    const cur = editing ? { kind: kindOf(editing), size: editing.size, win: editing.win } : b.brush;
    const full = b.board.jobs.length >= E.BOARD_LIMITS.jobs;
    $('builder').innerHTML =
      '<h2>Build a board</h2>' +
      '<p class="tally">' + (editing
        ? '<b>Changing ' + esc(describe(editing)) + '.</b> Tap the map to move it.'
        : full ? 'The board is full at ' + E.BOARD_LIMITS.jobs + ' jobs. Tap a job to change it.'
          : 'Tap the map to drop a job. Tap a job to change, move or remove it.') + '</p>' +
      '<label class="bname"><span>Board name</span><input id="bName" type="text" maxlength="' + E.BOARD_LIMITS.name + '" placeholder="Friday on the east side" value="' + esc(b.board.name) + '" autocomplete="off"></label>' +
      choices('Trucks', 'trucks', [1, 2, 3].map((n) => ({ v: n, text: String(n) })), b.board.trucks) +
      '<div class="brush' + (editing ? ' editing' : '') + '">' +
      '<p>' + (editing ? 'This job' : 'Next job you drop') + '</p>' +
      choices('Job', 'kind', KINDS.map((k) => ({ v: k.key, text: k.name })), cur.kind) +
      choices('Can', 'size', E.BOARD_SIZES.map((n) => ({ v: n, text: n + 'yd' })), cur.size) +
      choices('Window', 'win', [{ v: 'any', text: 'Any time' }, { v: 'AM', text: 'AM' }, { v: 'PM', text: 'PM' }], cur.win || 'any') +
      (editing ? '<div class="grp"><span></span><button type="button" data-b="remove">Remove this job</button><button type="button" data-b="done">Done</button></div>' : '') +
      '</div>' +
      '<p id="bCheck" class="bcheck" role="status"></p>' +
      '<div class="btns">' +
      '<button class="primary" type="button" data-b="play"' + (b.board.jobs.length ? '' : ' disabled') + '>Play it</button>' +
      '<button type="button" data-b="link"' + (b.board.jobs.length ? '' : ' disabled') + '>Copy the link</button>' +
      '<button type="button" data-b="clear"' + (b.board.jobs.length ? '' : ' disabled') + '>Start over</button>' +
      '<button type="button" data-act="levels">All levels</button>' +
      '</div><p id="bNote" class="fine" role="status"></p>' +
      '<p class="fine">The board lives in its link. Send the link and anyone can play your board against the same optimizer. Nothing is uploaded.</p>';
    b.opts.onCount(b.board.jobs.length);
  }

  // What the optimizer makes of the board, so the builder knows what they have made.
  function check() {
    clearTimeout(b.checkTimer);
    const el = $('bCheck');
    if (!b.board.jobs.length) { el.textContent = 'No jobs yet.'; b.opts.onPar(null); return; }
    el.textContent = 'Running the optimizer…';
    b.checkTimer = setTimeout(() => {
      if (!b) return;
      const scn = E.makeScenario(E.customLevel(b.board));
      const best = E.scorePlan(scn, E.optimize(scn));
      const n = b.board.jobs.length;
      $('bCheck').textContent = n + (n === 1 ? ' job' : ' jobs') + ' · the optimizer makes ' + E.money(best.profit) + ' with ' +
        best.chains + (best.chains === 1 ? ' chain' : ' chains') +
        (best.overtimeMin > 0 ? ', ' + Math.round(best.overtimeMin) + ' min of overtime' : '') +
        (best.lateCount ? ', ' + best.lateCount + ' late' : '') +
        (best.missed.length ? ' and leaves ' + best.missed.length + ' off the trucks: too much for ' + (b.board.trucks === 1 ? 'one truck' : b.board.trucks + ' trucks') + ', or not worth the drive' : '') + '.';
      b.opts.onPar(best.profit);
    }, 250);
  }

  function changed() {
    saveDraft();
    drawMap();
    drawPanel();
    check();
  }

  // ---------- moves ----------

  function mapPoint(e) {
    const svg = $('map');
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const lim = (v, max) => Math.round(Math.min(max - E.BOARD_EDGE, Math.max(E.BOARD_EDGE, v / S)) * 10) / 10;
    return { x: lim(p.x, E.MAP.w), y: lim(p.y, E.MAP.h) };
  }

  // A job on top of the yard or a dump hides it, and no customer lives there.
  function blocked(p) {
    const f = [E.FACILITIES.yard].concat(E.FACILITIES.dumps).find((x) => Math.hypot(x.x - p.x, x.y - p.y) < 1.2);
    return f ? 'That spot is the ' + f.name.toLowerCase() + '. Drop the job beside it.' : null;
  }

  function onMapClick(e) {
    if (!b) return;
    const pin = e.target.closest('[data-bjob]');
    if (pin) {
      const i = Number(pin.dataset.bjob);
      b.sel = b.sel === i ? null : i;
      drawMap();
      drawPanel();
      return;
    }
    const p = mapPoint(e);
    const why = blocked(p);
    if (why) return b.opts.toast(why, 'bad');
    if (b.sel != null) {
      Object.assign(b.board.jobs[b.sel], p);
      return changed();
    }
    if (b.board.jobs.length >= E.BOARD_LIMITS.jobs) return b.opts.toast('A board holds ' + E.BOARD_LIMITS.jobs + ' jobs at most', 'bad');
    const k = KINDS.find((x) => x.key === b.brush.kind);
    b.board.jobs.push({ type: k.type, long: k.long, size: b.brush.size, win: b.brush.win, x: p.x, y: p.y });
    changed();
  }

  function onPanelClick(e) {
    const t = e.target.closest('[data-b]');
    if (!b || !t) return;
    const act = t.dataset.b, v = t.dataset.v;
    const editing = b.sel != null ? b.board.jobs[b.sel] : null;
    if (act === 'trucks') { b.board.trucks = Number(v); return changed(); }
    if (act === 'kind' || act === 'size' || act === 'win') {
      const next = { kind: editing ? kindOf(editing) : b.brush.kind, size: editing ? editing.size : b.brush.size, win: editing ? editing.win : b.brush.win };
      if (act === 'kind') next.kind = v;
      if (act === 'size') next.size = Number(v);
      if (act === 'win') next.win = v === 'any' ? null : v;
      b.brush = next; // the next job dropped takes after the last one touched
      if (!editing) return drawPanel();
      const k = KINDS.find((x) => x.key === next.kind);
      Object.assign(editing, { type: k.type, long: k.long, size: next.size, win: next.win });
      return changed();
    }
    if (act === 'remove') { b.board.jobs.splice(b.sel, 1); b.sel = null; return changed(); }
    if (act === 'done') { b.sel = null; drawMap(); return drawPanel(); }
    if (act === 'clear') { b.board.jobs = []; b.sel = null; return changed(); }
    if (act === 'play') return b.opts.onPlay(E.encodeBoard(b.board));
    if (act === 'link') return b.opts.onLink(E.encodeBoard(b.board), $('bNote'));
  }

  function onNameInput(e) {
    if (!b || e.target.id !== 'bName') return;
    b.board.name = e.target.value;
    saveDraft();
  }

  $('map').addEventListener('click', onMapClick);
  $('builder').addEventListener('click', onPanelClick);
  $('builder').addEventListener('input', onNameInput);

  /*
   * opts: { code, scenery, toast(msg, kind), onPlay(code), onLink(code, noteEl), onCount(n), onPar(profit|null) }
   * code is a board to start from (a remix); without one the last draft is reopened.
   * Throws if code cannot be read.
   */
  function open(opts) {
    const board = (opts.code ? E.decodeBoard(opts.code) : loadDraft()) || { name: '', trucks: 2, jobs: [] };
    b = { opts, board, brush: { kind: 'P', size: 30, win: null }, sel: null, checkTimer: null };
    $('builder').innerHTML = '';
    changed();
  }

  function close() {
    if (!b) return;
    clearTimeout(b.checkTimer);
    b = null;
    $('builder').innerHTML = '';
  }

  window.DispatchBuilder = { open, close, isOpen: () => !!b };
}
