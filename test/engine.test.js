'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

// A tiny hand-built board so each rule can be checked on its own.
function board(jobs, trucks) {
  const jobById = {};
  for (const j of jobs) jobById[j.id] = Object.assign({ win: null, label: 'Test', arriveAt: 1 }, j);
  return {
    levelId: 'test', seed: 1, trucks: trucks || 1, hold: 30,
    jobs: Object.values(jobById), jobById,
    yard: E.FACILITIES.yard, dumps: E.FACILITIES.dumps,
  };
}

const yard = E.FACILITIES.yard;

test('a pickup followed by a same-size delivery chains with no yard trip between', () => {
  const scn = board([
    { id: 'P', type: 'P', size: 30, x: yard.x + 3, y: yard.y },
    { id: 'D', type: 'D', size: 30, x: yard.x + 4, y: yard.y + 2 },
  ]);
  const r = E.simulateTruck(scn, [{ jobId: 'P', dump: 'T' }, { jobId: 'D', dump: null }]);
  assert.equal(r.chains, 1);
  assert.equal(r.yardTrips, 0);
});

test('a delivery of a different size after a dump forces a yard trip', () => {
  const scn = board([
    { id: 'P', type: 'P', size: 30, x: yard.x + 3, y: yard.y },
    { id: 'D', type: 'D', size: 20, x: yard.x + 4, y: yard.y + 2 },
  ]);
  const r = E.simulateTruck(scn, [{ jobId: 'P', dump: 'T' }, { jobId: 'D', dump: null }]);
  assert.equal(r.chains, 0);
  assert.equal(r.yardTrips, 1);
});

test('the first delivery of the day loads its can at the yard', () => {
  const scn = board([{ id: 'D', type: 'D', size: 20, x: yard.x + 2, y: yard.y }]);
  const r = E.simulateTruck(scn, [{ jobId: 'D', dump: null }]);
  assert.equal(r.yardTrips, 1);
  assert.equal(r.fees, 0);
});

test('reaching an AM job after noon counts as late and costs the penalty', () => {
  const far = { x: 23, y: 1 };
  const jobs = [];
  for (let i = 0; i < 4; i++) jobs.push({ id: 'P' + i, type: 'P', size: 30, x: far.x, y: far.y + i * 0.1 });
  jobs.push({ id: 'AM', type: 'D', size: 20, x: 1, y: 15, win: { label: 'AM', from: 420, to: 720 } });
  const scn = board(jobs);
  const route = jobs.map((j) => ({ jobId: j.id, dump: 'C' }));
  const r = E.simulateTruck(scn, route);
  assert.deepEqual(r.late, ['AM']);
  assert.equal(r.lateCost, E.RULES.latePenalty);
});

test('arriving before a PM window waits until noon', () => {
  const scn = board([{ id: 'PM', type: 'D', size: 20, x: yard.x + 1, y: yard.y, win: { label: 'PM', from: 720, to: 1020 } }]);
  const r = E.simulateTruck(scn, [{ jobId: 'PM', dump: null }]);
  const job = r.stops.find((s) => s.kind === 'job');
  assert.equal(job.t0, 720);
  assert.equal(r.late.length, 0);
});

test('a job left off every truck is a missed call with no revenue', () => {
  const scn = board([
    { id: 'A', type: 'D', size: 20, x: 8, y: 9 },
    { id: 'B', type: 'P', size: 20, x: 9, y: 9 },
  ]);
  const s = E.scorePlan(scn, { routes: [[{ jobId: 'A', dump: null }]] });
  assert.deepEqual(s.missed, ['B']);
  assert.equal(s.revenue, E.RULES.revenue.D);
});

test('putting the same job on two trucks is rejected', () => {
  const scn = board([{ id: 'A', type: 'D', size: 20, x: 8, y: 9 }], 2);
  assert.throws(() => E.scorePlan(scn, { routes: [[{ jobId: 'A' }], [{ jobId: 'A' }]] }), /twice/);
});

test('with no dump chosen, a pickup beside the county landfill goes to the county', () => {
  const c = E.dumpById('C');
  const scn = board([{ id: 'P', type: 'P', size: 30, x: c.x - 1, y: c.y }]);
  const r = E.simulateTruck(scn, [{ jobId: 'P', dump: null }]);
  assert.equal(r.stops.find((s) => s.kind === 'dump').dump, 'C');
});

test('a parked truck costs nothing', () => {
  const r = E.simulateTruck(board([], 1), []);
  assert.equal(r.profit, 0);
});

test('every minute a truck is out costs truck time', () => {
  const scn = board([{ id: 'D', type: 'D', size: 20, x: yard.x + 2, y: yard.y }]);
  const r = E.simulateTruck(scn, [{ jobId: 'D', dump: null }]);
  assert.equal(r.truckCost, (r.workMin / 60) * E.RULES.truckPerHour + r.miles * E.RULES.costPerMile);
});

test('the same level always deals the same board', () => {
  const a = E.makeScenario(E.LEVELS[0]);
  const b = E.makeScenario(E.LEVELS[0]);
  assert.deepEqual(a.jobs, b.jobs);
});

test('the optimizer beats a naive round-robin board on every level', () => {
  for (const level of E.LEVELS) {
    const scn = E.makeScenario(level);
    const naive = { routes: Array.from({ length: scn.trucks }, () => []) };
    scn.jobs.forEach((j, i) => naive.routes[i % scn.trucks].push({ jobId: j.id, dump: E.nearestDump(j) }));
    const opt = E.optimize(scn);
    assert.ok(
      E.scorePlan(scn, opt).profit > E.scorePlan(scn, naive).profit,
      level.id + ': optimizer should beat round-robin'
    );
  }
});

test('the optimizer returns the same board for the same scenario', () => {
  const scn = E.makeScenario(E.LEVELS[1]);
  assert.deepEqual(E.optimize(scn), E.optimize(scn));
});

test('the coaching names extra tip fees when the player always uses the pricier dump', () => {
  const scn = E.makeScenario(E.LEVELS[1]);
  const opt = E.optimize(scn);
  const allTransfer = { routes: opt.routes.map((r) => r.map((it) => ({ jobId: it.jobId, dump: 'T' }))) };
  const tips = E.explain(scn, E.scorePlan(scn, allTransfer), E.scorePlan(scn, opt));
  assert.ok(tips.some((t) => t.key === 'fees'));
});

test('grade calls a board that matches the optimizer a win', () => {
  assert.equal(E.grade(5000, 5000).name, 'Beat the machine');
  assert.equal(E.grade(4000, 5000).pct, 80);
});

function overtimeTip(secondRoute) {
  const jobs = [];
  for (let i = 0; i < 16; i++) jobs.push({ id: 'P' + i, type: 'P', size: 30, x: 23, y: 1 + i * 0.1 });
  const scn = board(jobs, 2);
  const run = (from, to) => jobs.slice(from, to).map((j) => ({ jobId: j.id, dump: 'C' }));
  const mine = E.scorePlan(scn, { routes: [run(0, 8), secondRoute ? run(8, 16) : []] });
  const theirs = Object.assign({}, mine, { overtimeMin: 0 });
  return E.explain(scn, mine, theirs).find((t) => t.key === 'overtime').detail;
}

test('the overtime coaching says to balance when another truck finished on time', () => {
  assert.match(overtimeTip(false), /another had room/);
});

test('the overtime coaching does not claim spare room when every truck ran over', () => {
  assert.doesNotMatch(overtimeTip(true), /another had room/);
});

test('alternating calls between trucks without planning does not earn a solid board', () => {
  const scn = E.makeScenario(E.LEVELS[0]);
  const routes = Array.from({ length: scn.trucks }, () => []);
  scn.jobs.forEach((j, i) => routes[i % scn.trucks].push({ jobId: j.id, dump: E.nearestDump(j) }));
  const g = E.grade(E.scorePlan(scn, { routes }).profit, E.scorePlan(scn, E.optimize(scn)).profit);
  assert.ok(g.pct < 90, 'round-robin graded ' + g.pct + '% (' + g.name + ')');
});

test('a player who takes 8 seconds per call drops nothing on the numbered levels', () => {
  for (const level of E.LEVELS) {
    let free = 0;
    for (const j of E.makeScenario(level).jobs) {
      free = Math.max(free, j.arriveAt) + 8;
      assert.ok(free <= j.arriveAt + level.hold, level.id + ': ' + j.id + ' hung up');
    }
  }
});

test('a dump and return hauls the full can to the dump and brings the empty back to the same site', () => {
  const scn = board([{ id: 'R', type: 'R', size: 30, x: yard.x + 3, y: yard.y + 1 }]);
  const r = E.simulateTruck(scn, [{ jobId: 'R', dump: 'T' }]);
  const kinds = r.stops.map((s) => s.kind);
  assert.deepEqual(kinds, ['job', 'dump', 'return', 'home']);
  const back = r.stops.find((s) => s.kind === 'return');
  assert.deepEqual([back.x, back.y], [yard.x + 3, yard.y + 1]);
  assert.equal(r.fees, E.dumpById('T').fee);
  assert.equal(r.yardTrips, 0);
});

test('a dump and return leaves the truck empty-handed, so the next delivery loads at the yard', () => {
  const scn = board([
    { id: 'R', type: 'R', size: 30, x: yard.x + 3, y: yard.y },
    { id: 'D', type: 'D', size: 30, x: yard.x + 4, y: yard.y + 2 },
  ]);
  const r = E.simulateTruck(scn, [{ jobId: 'R', dump: 'T' }, { jobId: 'D', dump: null }]);
  assert.equal(r.chains, 0);
  assert.equal(r.yardTrips, 1);
});

test('a truck carrying an empty can drops it at the yard before a dump and return', () => {
  const scn = board([
    { id: 'P', type: 'P', size: 30, x: yard.x + 3, y: yard.y },
    { id: 'R', type: 'R', size: 30, x: yard.x + 4, y: yard.y + 2 },
  ]);
  const r = E.simulateTruck(scn, [{ jobId: 'P', dump: 'T' }, { jobId: 'R', dump: 'T' }]);
  assert.equal(r.yardTrips, 1);
});

test('with no dump chosen, a dump and return beside the county landfill goes to the county', () => {
  const c = E.dumpById('C');
  const scn = board([{ id: 'R', type: 'R', size: 30, x: c.x - 1, y: c.y }]);
  const r = E.simulateTruck(scn, [{ jobId: 'R', dump: null }]);
  assert.equal(r.stops.find((s) => s.kind === 'dump').dump, 'C');
});

test('a job names the part of town it is in', () => {
  assert.equal(E.areaName({ x: 2, y: 2 }), 'Northwest');
  assert.equal(E.areaName({ x: 12, y: 8 }), 'Central');
  assert.equal(E.areaName({ x: 22, y: 8 }), 'East side');
  assert.equal(E.areaName({ x: 12, y: 15 }), 'South side');
});

test('every job type has a plain-words description', () => {
  for (const type of Object.keys(E.TYPE_NAMES)) assert.ok(E.TYPE_HELP[type], type);
});

test('setting the can back down on a dump and return takes 5 minutes', () => {
  const scn = board([{ id: 'R', type: 'R', size: 30, x: yard.x + 3, y: yard.y + 1 }]);
  const back = E.simulateTruck(scn, [{ jobId: 'R', dump: 'T' }]).stops.find((s) => s.kind === 'return');
  assert.equal(back.t1 - back.t0, 5);
});

test('a long swap takes 15 minutes more on site than a standard swap', () => {
  const at = { x: yard.x + 3, y: yard.y + 1 };
  const site = (long) => {
    const scn = board([Object.assign({ id: 'E', type: 'E', size: 30, long }, at)]);
    const s = E.simulateTruck(scn, [{ jobId: 'E', dump: 'T' }]).stops.find((x) => x.kind === 'job');
    return s.t1 - s.t0;
  };
  assert.equal(site(true) - site(false), 15);
});

test('a swap run as a dump and return needs no empty from the yard and still pays as a swap', () => {
  const scn = board([{ id: 'E', type: 'E', size: 30, x: yard.x + 3, y: yard.y + 1 }]);
  const r = E.simulateTruck(scn, [{ jobId: 'E', dump: 'T', dr: true }]);
  assert.equal(r.yardTrips, 0);
  assert.ok(r.stops.some((s) => s.kind === 'return'));
  assert.equal(r.revenue, E.RULES.revenue.E);
});

test('only a swap can be run as a dump and return', () => {
  const scn = board([{ id: 'D', type: 'D', size: 30, x: yard.x + 3, y: yard.y }]);
  assert.throws(() => E.simulateTruck(scn, [{ jobId: 'D', dump: null, dr: true }]), /only a swap/);
});

test('mid-route with no can on the truck, a swap beside the dump pays more as a dump and return', () => {
  const t = E.dumpById('T');
  const scn = board([
    { id: 'D', type: 'D', size: 20, x: t.x + 3, y: t.y - 1.5 },
    { id: 'E', type: 'E', size: 30, long: true, x: t.x + 1, y: t.y + 1 },
  ]);
  const swap = E.simulateTruck(scn, [{ jobId: 'D', dump: null }, { jobId: 'E', dump: 'T' }]).profit;
  const dr = E.simulateTruck(scn, [{ jobId: 'D', dump: null }, { jobId: 'E', dump: 'T', dr: true }]).profit;
  assert.ok(dr > swap, 'dump and return ' + dr + ' vs swap ' + swap);
});

test('a swap that can take a chained empty pays more as a swap', () => {
  const t = E.dumpById('T');
  const scn = board([
    { id: 'P', type: 'P', size: 30, x: t.x - 1, y: t.y + 1 },
    { id: 'E', type: 'E', size: 30, x: 20, y: 14 },
  ]);
  const swap = E.simulateTruck(scn, [{ jobId: 'P', dump: 'T' }, { jobId: 'E', dump: 'C' }]).profit;
  const dr = E.simulateTruck(scn, [{ jobId: 'P', dump: 'T' }, { jobId: 'E', dump: 'C', dr: true }]).profit;
  assert.ok(swap > dr, 'swap ' + swap + ' vs dump and return ' + dr);
});

test('on the close-to-the-dump level the optimizer runs some swaps as dump and returns', () => {
  const level = E.LEVELS.find((l) => l.id === 'level-4');
  const scn = E.makeScenario(level);
  assert.ok(scn.jobs.some((j) => j.long), 'the level deals long swaps');
  const opt = E.optimize(scn);
  assert.ok(opt.routes.flat().some((it) => it.dr), 'optimizer used a dump and return');
});

test('the coaching prices the swaps the player should have run as dump and returns', () => {
  const scn = E.makeScenario(E.LEVELS.find((l) => l.id === 'level-4'));
  const opt = E.optimize(scn);
  const allSwaps = { routes: opt.routes.map((r) => r.map((it) => ({ jobId: it.jobId, dump: it.dump }))) };
  const tip = E.explain(scn, E.scorePlan(scn, allSwaps), E.scorePlan(scn, opt)).find((t) => t.key === 'dr');
  assert.ok(tip && tip.dollars > 0);
});
