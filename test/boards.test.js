'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

const board = (over) => Object.assign({
  name: 'East side Friday',
  trucks: 2,
  jobs: [
    { type: 'P', size: 30, long: false, win: null, x: 9.5, y: 8 },
    { type: 'D', size: 30, long: false, win: 'AM', x: 12.3, y: 6.1 },
    { type: 'E', size: 20, long: true, win: 'PM', x: 20, y: 12 },
    { type: 'R', size: 40, long: false, win: null, x: 23, y: 15 },
  ],
}, over);

test('a board survives the trip through a link unchanged', () => {
  assert.deepEqual(E.decodeBoard(E.encodeBoard(board())), board());
});

test('a board link stays short: seven characters a job', () => {
  assert.equal(E.encodeBoard(board({ name: '' })), '1~2~P3x2n28D3a3f1pL2p5k3cR4x6e46~');
});

test('a name with spaces, a tilde and an emoji comes back as typed', () => {
  const name = 'Jed’s yard ~ rush 🚛';
  assert.equal(E.decodeBoard(E.encodeBoard(board({ name }))).name, name);
});

test('a name is trimmed to forty characters and loses control characters', () => {
  const name = E.decodeBoard(E.encodeBoard(board({ name: 'a\u0000b' + 'x'.repeat(60) }))).name;
  assert.deepEqual([name.length, name.slice(0, 4)], [40, 'a bx']);
});

test('a link from a newer version of the game is refused by name', () => {
  assert.throws(() => E.decodeBoard('2~2~P3x2n28~x'), /version "2"/);
});

test('a link cut short is refused', () => {
  assert.throws(() => E.decodeBoard('1~2~P3x2n28'), /cut short/);
});

test('a job that cannot be read names which job it was', () => {
  assert.throws(() => E.decodeBoard('1~2~P3x2n28Z9x0000~x'), /Job 2 .*"Z9x0000"/);
});

test('a link asking for more trucks than the yard has is refused', () => {
  assert.throws(() => E.decodeBoard('1~9~P3x2n28~x'), /1 to 3 trucks, got 9/);
});

test('a link with no jobs is refused', () => {
  assert.throws(() => E.decodeBoard('1~2~~x'), /1 to 24 jobs, got 0/);
});

test('a link with more jobs than a board holds is refused', () => {
  assert.throws(() => E.decodeBoard('1~2~' + 'P3x2n28'.repeat(25) + '~x'), /got 25/);
});

test('a job placed off the map is refused', () => {
  assert.throws(() => E.decodeBoard('1~2~P3xzz28~x'), /off the map/);
});

test('a name that is not valid link text is refused with the reason', () => {
  assert.throws(() => E.decodeBoard('1~2~P3x2n28~%E0%A4%A'), /name in this board link/);
});

test('only a swap can be saved as a long swap', () => {
  const jobs = [{ type: 'D', size: 20, long: true, win: null, x: 5, y: 5 }];
  assert.throws(() => E.encodeBoard(board({ jobs })), /only a swap/);
});

test('a custom board plays as a scenario with its own jobs and windows', () => {
  const scn = E.makeScenario(E.customLevel(board()));
  assert.deepEqual(
    scn.jobs.map((j) => [j.id, j.type, j.size, j.long, j.win && j.win.label, j.x, j.y]),
    [['J1', 'P', 30, false, null, 9.5, 8], ['J2', 'D', 30, false, 'AM', 12.3, 6.1], ['J3', 'E', 20, true, 'PM', 20, 12], ['J4', 'R', 40, false, null, 23, 15]]
  );
});

test('the optimizer plans a custom board and chains its removal into the delivery', () => {
  const scn = E.makeScenario(E.customLevel(board()));
  const best = E.scorePlan(scn, E.optimize(scn));
  assert.deepEqual([best.missed.length, best.chains >= 1], [0, true]);
});

test('the same link always gives the same board to beat', () => {
  const a = E.makeScenario(E.customLevel(board()));
  const b = E.makeScenario(E.customLevel(E.decodeBoard(E.encodeBoard(board()))));
  assert.equal(E.scorePlan(a, E.optimize(a)).profit, E.scorePlan(b, E.optimize(b)).profit);
});

test('an unnamed board is called a custom board', () => {
  assert.equal(E.customLevel(board({ name: '  ' })).name, 'Custom board');
});
