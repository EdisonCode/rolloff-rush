'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/progress.js');

const LEVELS = ['level-1', 'level-2', 'level-3', 'level-4'];
const day = (over) => Object.assign({ boardId: 'level-1', daily: false, day: 100, pct: 80, profit: 3000, jobs: 12, chains: 3 }, over);
const played = (runs) => runs.reduce((p, r) => P.record(p, day(r)), P.empty());

test('stars follow the share of the optimizer profit: 70, 90 and 95 percent', () => {
  assert.deepEqual([0, 69, 70, 89, 90, 94, 95, 104].map(P.stars), [0, 0, 1, 1, 2, 2, 3, 3]);
});

test('the next star says how many dollars the day is short', () => {
  assert.deepEqual(P.nextStar(0, 4000), { star: 1, dollars: 2780 });
  assert.deepEqual(P.nextStar(3700, 4000), { star: 3, dollars: 80 });
});

test('a day at the profit asked for a star earns that star', () => {
  const best = 4251;
  for (const n of [1, 2, 3]) {
    const profit = P.profitForStar(n, best);
    assert.equal(P.stars(Math.round((profit / best) * 100)), n);
  }
});

test('there is no next star once all three are earned', () => {
  assert.equal(P.nextStar(3900, 4000), null);
});

test('a level keeps its best day when a worse one follows', () => {
  const p = played([{ pct: 92, profit: 3900 }, { pct: 75, profit: 3100 }]);
  assert.deepEqual(p.boards['level-1'], { pct: 92, profit: 3900, plays: 2 });
});

test('recording a day leaves the earlier record untouched', () => {
  const before = P.empty();
  P.record(before, day());
  assert.deepEqual(before, P.empty());
});

test('every finished day adds to the career totals', () => {
  const p = played([{ jobs: 12, chains: 3 }, { boardId: 'level-2', jobs: 10, chains: 5 }]);
  assert.deepEqual(p.totals, { days: 2, jobs: 22, chains: 8 });
});

test('a day with a missing number is refused', () => {
  assert.throws(() => P.record(P.empty(), day({ pct: NaN })), /needs a number for pct/);
});

test('playing the daily board on days in a row builds a streak', () => {
  const p = played([{ daily: true, day: 100 }, { daily: true, day: 101 }, { daily: true, day: 102 }]);
  assert.equal(p.daily.streak, 3);
});

test('playing the daily board twice in one day counts once and keeps the better score', () => {
  const p = played([{ daily: true, day: 100, pct: 96 }, { daily: true, day: 100, pct: 80 }]);
  assert.deepEqual([p.daily.streak, p.daily.pct, p.daily.plays], [1, 96, 2]);
});

test('a skipped day starts the streak over but the best streak is remembered', () => {
  const p = played([{ daily: true, day: 100 }, { daily: true, day: 101 }, { daily: true, day: 103 }]);
  assert.deepEqual([p.daily.streak, p.daily.bestStreak], [1, 2]);
});

test('a streak is still alive the day after, and gone the day after that', () => {
  const p = played([{ daily: true, day: 100 }, { daily: true, day: 101 }]);
  assert.deepEqual([P.streak(p, 101), P.streak(p, 102), P.streak(p, 103)], [2, 2, 0]);
});

test('the daily board does not earn level stars', () => {
  const p = played([{ daily: true, day: 100, pct: 99 }]);
  assert.equal(P.career(p, LEVELS, 100).stars, 0);
});

test('a player with no finished day is a new hire', () => {
  const c = P.career(P.empty(), LEVELS, 100);
  assert.deepEqual([c.rank, c.stars, c.maxStars], ['New hire', 0, 12]);
});

test('the first star makes a trainee', () => {
  const c = P.career(played([{ pct: 70 }]), LEVELS, 100);
  assert.deepEqual([c.rank, c.nextRank], ['Trainee', { name: 'Dispatcher', stars: 3 }]);
});

test('rank climbs with stars: a third, two thirds, then every star', () => {
  const ranks = [4, 8, 11, 12].map((n) => {
    // n stars spread over the four levels, three at a time
    const runs = LEVELS.map((id, i) => ({ boardId: id, pct: [0, 70, 90, 95][Math.max(0, Math.min(3, n - i * 3))] }));
    return P.career(played(runs), LEVELS, 100).rank;
  });
  assert.deepEqual(ranks, ['Dispatcher', 'Senior dispatcher', 'Senior dispatcher', 'Lead dispatcher']);
});

test('the top rank has no next rank', () => {
  const c = P.career(played(LEVELS.map((id) => ({ boardId: id, pct: 97 }))), LEVELS, 100);
  assert.equal(c.nextRank, null);
});

test('boards matched or beaten are counted', () => {
  const c = P.career(played([{ pct: 100 }, { boardId: 'level-2', pct: 99 }]), LEVELS, 100);
  assert.equal(c.beaten, 1);
});

test('the day number moves by one from one calendar day to the next', () => {
  assert.equal(P.dayNumber(new Date(2027, 0, 1, 0, 5)) - P.dayNumber(new Date(2026, 11, 31, 23, 55)), 1);
});

test('a board a player built adds to the totals but earns no stars toward rank', () => {
  const p = played([{ boardId: 'b=1~1~D2x0a0a~', custom: true, pct: 100, jobs: 5, chains: 2 }]);
  assert.deepEqual([P.career(p, LEVELS, 100).stars, p.totals.jobs, Object.keys(p.boards).length], [0, 5, 0]);
});
