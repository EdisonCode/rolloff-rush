'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

const yard = E.FACILITIES.yard;
const NOON = 12 * 60;

// A hand-built board with events, so each rule can be checked on its own.
function board(jobs, events, trucks) {
  const jobById = {};
  for (const j of jobs) jobById[j.id] = Object.assign({ win: null, label: 'Test', arriveAt: 1 }, j);
  return {
    levelId: 'test', seed: 1, trucks: trucks || 1, hold: 30,
    jobs: Object.values(jobById), jobById,
    yard, dumps: E.FACILITIES.dumps, events: events || [],
  };
}

const removal = (id, dx, dy) => ({ id, type: 'P', size: 30, x: yard.x + dx, y: yard.y + (dy || 0) });
const delivery = (id, dx, dy) => ({ id, type: 'D', size: 30, x: yard.x + dx, y: yard.y + (dy || 0) });
const jobStop = (sim, id) => sim.stops.find((s) => s.kind === 'job' && s.jobId === id);
const profitOf = (scn, routes) => E.scorePlan(scn, { routes }).profit;

// ---------- events ----------

test('before an event happens the board is the morning board', () => {
  const scn = board([removal('A', 3)], [{ kind: 'call', at: NOON, job: Object.assign(delivery('B', 4), { win: null, release: NOON }) }]);
  assert.deepEqual(E.reveal(scn, NOON - 1).jobs.map((j) => j.id), ['A']);
});

test('a same-day call joins the board at the time the customer calls', () => {
  const scn = board([removal('A', 3)], [{ kind: 'call', at: NOON, job: Object.assign(delivery('B', 4), { win: null, release: NOON }) }]);
  assert.deepEqual(E.reveal(scn, NOON).jobs.map((j) => j.id), ['A', 'B']);
});

test('a truck is not sent to a same-day call before the customer has called', () => {
  const scn = E.reveal(board([], [{ kind: 'call', at: NOON, job: Object.assign(delivery('B', 4), { win: null, release: NOON }) }]), NOON);
  const sim = E.simulateTruck(scn, [{ jobId: 'B', dump: null }]);
  assert.equal(jobStop(sim, 'B').begin, NOON);
});

test('a backed-up dump costs the longer wait only to trucks that pull in after it backs up', () => {
  const scn = board([removal('A', 3)], [{ kind: 'line', at: NOON, dump: 'T', wait: 60 }]);
  const dumpMin = (s) => { const d = E.simulateTruck(s, [{ jobId: 'A', dump: 'T' }]).stops.find((x) => x.kind === 'dump'); return d.t1 - d.t0; };
  assert.deepEqual([dumpMin(E.reveal(scn, NOON)), dumpMin(E.reveal(board([Object.assign(removal('A', 3), { win: { label: 'PM', from: NOON, to: 1020 } })], scn.events), NOON))], [20, 75]);
});

test('with one dump backed up the truck is sent to the other when that is cheaper', () => {
  const near = { id: 'A', type: 'P', size: 30, x: 12, y: 8, win: { label: 'PM', from: NOON, to: 1020 } };
  const quiet = E.simulateTruck(board([near]), [{ jobId: 'A', dump: null }]);
  const jammed = E.simulateTruck(E.reveal(board([near], [{ kind: 'line', at: 480, dump: 'T', wait: 240 }]), NOON), [{ jobId: 'A', dump: null }]);
  assert.deepEqual([quiet.stops.find((s) => s.kind === 'dump').dump, jammed.stops.find((s) => s.kind === 'dump').dump], ['T', 'C']);
});

test('a truck sent to a blocked site after the block is known waits until it clears', () => {
  const scn = E.reveal(board([removal('A', 3)], [{ kind: 'blocked', at: 420, jobId: 'A', until: 600 }]), 420);
  assert.equal(jobStop(E.simulateTruck(scn, [{ jobId: 'A', dump: 'T' }]), 'A').arrive, 600);
});

test('a truck already on its way before the block was known is not held up', () => {
  const scn = E.reveal(board([removal('A', 3)], [{ kind: 'blocked', at: 425, jobId: 'A', until: 600 }]), 425);
  assert.ok(jobStop(E.simulateTruck(scn, [{ jobId: 'A', dump: 'T' }]), 'A').arrive < 440);
});

test('nothing is under way at the start of the shift', () => {
  const scn = board([removal('A', 3), delivery('B', 4)]);
  assert.equal(E.lockedCount(scn, [{ jobId: 'A', dump: 'T' }, { jobId: 'B', dump: null }], E.RULES.shiftStart), 0);
});

test('a job the truck has set off for is under way; the one after it is not', () => {
  const scn = board([removal('A', 3), delivery('B', 4)]);
  assert.equal(E.lockedCount(scn, [{ jobId: 'A', dump: 'T' }, { jobId: 'B', dump: null }], E.RULES.shiftStart + 5), 1);
});

test('the next event is the first one after the clock, then none', () => {
  const scn = board([removal('A', 3)], [{ kind: 'line', at: 600, dump: 'C', wait: 60 }, { kind: 'line', at: 700, dump: 'T', wait: 60 }]);
  assert.deepEqual([E.nextEvent(scn, 420).at, E.nextEvent(scn, 600).at, E.nextEvent(scn, 700)], [600, 700, null]);
});

// ---------- generated boards ----------

test('the levels without events deal the boards they always dealt', () => {
  const scn = E.makeScenario(E.LEVELS[0]);
  assert.deepEqual([scn.events.length, scn.jobs.length, Math.round(E.scorePlan(scn, E.optimize(scn)).profit)], [0, 14, 4251]);
});

test('the curveballs level deals one of each event at different times', () => {
  const ev = E.makeScenario(E.LEVELS.find((l) => l.id === 'level-5')).events;
  assert.deepEqual([ev.map((e) => e.kind).sort(), new Set(ev.map((e) => e.at)).size], [['blocked', 'call', 'line'], 3]);
});

test('a blocked site is never a delivery or a job with a promised window', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const scn = E.makeScenario(E.LEVELS.find((l) => l.id === 'level-5'), seed);
    for (const ev of scn.events.filter((e) => e.kind === 'blocked')) {
      const j = scn.jobById[ev.jobId];
      assert.ok(j.type !== 'D' && !j.win, 'seed ' + seed + ' blocked ' + j.type + (j.win ? ' with a window' : ''));
    }
  }
});

test('a level asking for an event the game does not have is refused', () => {
  assert.throws(() => E.makeScenario(Object.assign({}, E.LEVELS[0], { events: ['flood'], eventCount: 1 })), /does not have: flood/);
});

// ---------- the optimizer's day ----------

test('on a board with no events the optimizer day is its morning plan', () => {
  const scn = E.makeScenario(E.LEVELS[0]);
  const day = E.optimizeDay(scn);
  assert.deepEqual([day.stages.length, day.routes], [1, E.optimize(scn).routes]);
});

test('re-planning leaves the work under way where it was', () => {
  const scn = E.makeScenario(E.LEVELS.find((l) => l.id === 'level-5'));
  const day = E.optimizeDay(scn);
  for (let k = 1; k < day.stages.length; k++) {
    const at = day.stages[k].at;
    const now = E.reveal(scn, at);
    day.stages[k - 1].routes.forEach((r, ti) => {
      const n = E.lockedCount(now, r, at);
      assert.deepEqual(day.stages[k].routes[ti].slice(0, n), r.slice(0, n), 'truck ' + (ti + 1) + ' at ' + E.clock(at));
    });
  }
});

test('re-planning beats driving the morning plan into every curveball', () => {
  const scn = E.makeScenario(E.LEVELS.find((l) => l.id === 'level-5'));
  const day = E.optimizeDay(scn);
  const end = E.reveal(scn, 24 * 60);
  assert.ok(profitOf(end, day.routes) > profitOf(end, day.stages[0].routes) + 100);
});

test('the optimizer picks up the same-day call', () => {
  const scn = E.makeScenario(E.LEVELS.find((l) => l.id === 'level-5'));
  assert.deepEqual(E.scorePlan(E.reveal(scn, 24 * 60), { routes: E.optimizeDay(scn).routes }).missed, []);
});

// ---------- one move at a time ----------

const twoTrucks = () => board([removal('A', 3), delivery('B', 4, 1)], [], 2);
const apart = [[{ jobId: 'A', dump: 'T' }], [{ jobId: 'B', dump: null }]];

test('the best move puts a delivery behind the removal whose can it can take', () => {
  const scn = twoTrucks();
  const after = E.applyMove(apart, E.bestMove(scn, apart));
  assert.deepEqual([after.map((r) => r.map((it) => it.jobId)).filter((r) => r.length), E.scorePlan(scn, { routes: after }).chains], [[['A', 'B']], 1]);
});

test('making the best move raises the day by exactly what it promised', () => {
  const scn = twoTrucks();
  const m = E.bestMove(scn, apart);
  assert.ok(Math.abs(profitOf(scn, E.applyMove(apart, m)) - profitOf(scn, apart) - m.gain) < 0.01);
});

test('a move later on the same truck lands where it was pointed', () => {
  const routes = [[{ jobId: 'A' }, { jobId: 'B' }, { jobId: 'C' }]];
  const out = E.applyMove(routes, { kind: 'move', jobId: 'A', from: { ti: 0, pos: 0 }, to: { ti: 0, pos: 3 } });
  assert.deepEqual(out[0].map((it) => it.jobId), ['B', 'C', 'A']);
});

test('applying a move leaves the board it was given untouched', () => {
  const before = JSON.stringify(apart);
  E.applyMove(apart, E.bestMove(twoTrucks(), apart));
  assert.equal(JSON.stringify(apart), before);
});

test('a waiting job is put on a truck when that pays', () => {
  const m = E.bestMove(twoTrucks(), [[{ jobId: 'A', dump: 'T' }], []], { waiting: ['B'] });
  assert.deepEqual([m.kind, m.jobId, m.to], ['place', 'B', { ti: 0, pos: 1 }]);
});

test('the best move never touches a job that is under way', () => {
  const m = E.bestMove(twoTrucks(), apart, { locked: [1, 1] });
  assert.equal(m, null);
});

test('a load sent to the dear dump is pointed at the cheaper run', () => {
  const scn = board([{ id: 'A', type: 'P', size: 30, x: 20, y: 12 }]);
  const m = E.bestMove(scn, [[{ jobId: 'A', dump: 'T' }]]);
  assert.deepEqual([m.kind, m.dump], ['dump', 'C']);
});

test('a board the optimizer built has no single move left in it worth a dollar', () => {
  const scn = twoTrucks();
  assert.equal(E.bestMove(scn, E.optimize(scn).routes), null);
});
