#!/usr/bin/env node
/*
 * Draws img/routes.svg: the optimizer's real Level 1 day as a looping map
 * animation. Trucks drive their routes on the clock, served jobs fade,
 * deadhead legs show in red. Pure SVG + SMIL, so it plays inside an <img>
 * with no script (articles, READMEs, social posts).
 *
 * Regenerate with:  npm run routes
 */
'use strict';
const fs = require('fs');
const path = require('path');
const E = require('../js/engine.js');

const S = 10; // map miles -> SVG units (viewBox 240 x 160, same as the game)
const DAY_SEC = 14; // how long the working day takes to play
const HOLD_SEC = 3; // pause on the finished board before looping
const C = {
  land: '#1a2636', block: '#22324a', water: '#24496e', road: '#33435c', ink: '#eef1f5', card: '#172234',
  D: '#2f6fd6', P: '#e07b24', E: '#148f84', R: '#7b4fc9', alert: '#e8452c', trucks: ['#6fa3ec', '#f06c9b', '#f2c14e'],
};
const LETTER = { D: 'D', P: 'F', E: 'S', R: 'DR' };
const FONT = "font-family=\"system-ui, -apple-system, 'Segoe UI', sans-serif\"";

const scn = E.makeScenario(E.LEVELS[0]);
const plan = E.optimize(scn);
const score = E.scorePlan(scn, plan);
const sims = plan.routes.map((r) => E.simulateTruck(scn, r));

const dayStart = E.RULES.shiftStart;
const dayEnd = Math.max(...sims.map((s) => s.end));
const TOTAL = DAY_SEC + HOLD_SEC;
const f = (n) => Number(n.toFixed(2));
// Clock minute -> fraction of the whole loop.
const k = (t) => f(Math.min(1, Math.max(0, ((t - dayStart) / (dayEnd - dayStart)) * (DAY_SEC / TOTAL))));
const loop = 'dur="' + TOTAL + 's" repeatCount="indefinite"';

// ---------- background (same town as tools/og.html) ----------
const rng = E.mulberry32(42);
let blocks = '', trees = '';
for (let i = 0; i < 90; i++) {
  const x = rng() * 236, y = rng() * 156, w = 3 + rng() * 5, h = 3 + rng() * 4;
  blocks += '<rect x="' + f(x) + '" y="' + f(y) + '" width="' + f(w) + '" height="' + f(h) + '" rx=".8"/>';
}
for (let i = 0; i < 70; i++) trees += '<circle cx="' + f(rng() * 240) + '" cy="' + f(rng() * 160) + '" r="' + f(1.4 + rng() * 1.6) + '"/>';

let h = '<rect x="-10" y="-10" width="260" height="180" fill="' + C.land + '"/>' +
  '<path d="M-5 128 C40 110 70 150 118 132 S190 76 245 88" fill="none" stroke="' + C.water + '" stroke-width="7" stroke-linecap="round"/>' +
  '<g stroke="' + C.road + '" stroke-width="3.2" stroke-linecap="round" fill="none"><path d="M0 96 H240"/><path d="M150 0 V160"/><path d="M60 90 L110 45 L215 125"/><path d="M20 0 L60 90 L40 160"/></g>' +
  '<g fill="' + C.block + '">' + blocks + '</g><g fill="#7fa36f" opacity=".45">' + trees + '</g>';

// ---------- route legs, drawn as each truck drives them ----------
sims.forEach((sim, ti) => {
  for (const l of sim.legs) {
    const a = k(l.t0), b = Math.max(k(l.t1), a + 0.001);
    h += '<line x1="' + f(l.from.x * S) + '" y1="' + f(l.from.y * S) + '" x2="' + f(l.to.x * S) + '" y2="' + f(l.to.y * S) + '"' +
      ' stroke="' + (l.dead ? C.alert : C.trucks[ti]) + '" stroke-width="' + (l.dead ? 1.2 : 2) + '" stroke-linecap="round"' +
      ' pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="1">' +
      '<animate attributeName="stroke-dashoffset" values="1;1;0;0" keyTimes="0;' + a + ';' + f(b) + ';1" ' + loop + '/></line>';
  }
});

// ---------- yard and dumps ----------
const yard = E.FACILITIES.yard, tr = E.dumpById('T'), co = E.dumpById('C');
const lbl = 'paint-order="stroke" stroke="' + C.land + '" stroke-width="3" fill="' + C.ink + '" font-size="6.5" font-weight="800" text-anchor="middle" ' + FONT;
h += '<g transform="translate(' + yard.x * S + ' ' + yard.y * S + ')">' +
  '<rect x="-14" y="-9" width="28" height="18" rx="2" fill="' + C.card + '" stroke="#6fa3ec" stroke-width="1.4" stroke-dasharray="2 1.2"/>' +
  [-9, -3, 3, 9].map((cx) => '<path d="M' + (cx - 2.6) + ' -4 h5.2 l-.8 5 h-3.6z" fill="#6fa3ec"/>').join('') +
  '<text y="17" ' + lbl + '>Yard</text></g>' +
  '<g transform="translate(' + tr.x * S + ' ' + tr.y * S + ')"><path d="M-12 -2 L0 -11 L12 -2z" fill="#8a6d3b"/><rect x="-11" y="-2" width="22" height="11" fill="#b39566"/><rect x="-4" y="2" width="8" height="7" fill="#5b4626"/>' +
  '<text y="18" ' + lbl + '>Transfer $' + tr.fee + '</text></g>' +
  '<g transform="translate(' + co.x * S + ' ' + co.y * S + ')"><path d="M-17 6 C-11 -9 11 -11 17 6z" fill="#8f7a52"/><path d="M-17 6 C-11 -9 0 -10 3 -9 C-4 -4 -8 2 -9 6z" fill="#a89064"/>' +
  '<text y="15" ' + lbl + '>County $' + co.fee + '</text></g>';

// ---------- jobs: fade once a truck has finished there ----------
const doneAt = {};
for (const sim of sims) for (const s of sim.stops) if (s.kind === 'job') doneAt[s.jobId] = s.t1;
for (const j of scn.jobs) {
  const fade = doneAt[j.id] != null
    ? '<animate attributeName="opacity" values="1;1;.3;.3" keyTimes="0;' + k(doneAt[j.id]) + ';' + f(Math.min(1, k(doneAt[j.id]) + 0.01)) + ';1" ' + loop + '/>'
    : '';
  h += '<g transform="translate(' + f(j.x * S) + ' ' + f(j.y * S) + ')">' + fade +
    '<path d="M-7 -4.5 H7 L5.2 4.5 H-5.2z" fill="' + C[j.type] + '" stroke="' + C.card + '" stroke-width=".8"/>' +
    '<text y="2.1" font-size="5.6" font-weight="800" fill="#fff" text-anchor="middle" ' + FONT + '>' + LETTER[j.type] + j.size + '</text></g>';
}

// ---------- trucks ----------
sims.forEach((sim, ti) => {
  const pts = [[0, yard.x, yard.y]];
  for (const l of sim.legs) {
    pts.push([k(l.t0), l.from.x, l.from.y]);
    pts.push([k(l.t1), l.to.x, l.to.y]);
  }
  const last = pts[pts.length - 1];
  pts.push([1, last[1], last[2]]);
  // keyTimes must never go backwards.
  for (let i = 1; i < pts.length; i++) pts[i][0] = Math.max(pts[i][0], pts[i - 1][0]);
  h += '<g>' +
    '<animateTransform attributeName="transform" type="translate" calcMode="linear" ' + loop +
    ' keyTimes="' + pts.map((p) => p[0]).join(';') + '" values="' + pts.map((p) => f(p[1] * S) + ' ' + f(p[2] * S)).join(';') + '"/>' +
    '<rect x="-6" y="-4" width="12" height="8" rx="2" fill="' + C.trucks[ti] + '" stroke="#fff" stroke-width="1.2"/>' +
    '<text y="2.2" font-size="5.5" font-weight="800" fill="' + C.card + '" text-anchor="middle" ' + FONT + '>' + (ti + 1) + '</text></g>';
});

// ---------- clock and caption ----------
h += '<rect x="6" y="6" width="74" height="20" rx="4" fill="' + C.card + '" opacity=".9"/>' +
  '<text x="12" y="14" font-size="5.5" font-weight="600" fill="' + C.ink + '" opacity=".75" ' + FONT + '>Optimizer, Level 1</text>';
const clockStyle = 'x="12" y="22.5" font-size="7.5" font-weight="800" fill="' + C.ink + '" opacity="0" ' + FONT;
const ticks = [];
for (let t = dayStart; t < dayEnd; t += 15) ticks.push(t);
ticks.forEach((t, i) => {
  const on = k(t);
  const off = i + 1 < ticks.length ? k(ticks[i + 1]) : k(dayEnd);
  h += '<text ' + clockStyle + '>' + E.clock(t) +
    '<animate attributeName="opacity" calcMode="discrete" values="0;1;0" keyTimes="0;' + on + ';' + off + '" ' + loop + '/></text>';
});
// The finished day: show the result during the hold.
h += '<text ' + clockStyle + '>Day done: ' + E.money(score.profit) + ' profit' +
  '<animate attributeName="opacity" calcMode="discrete" values="0;1" keyTimes="0;' + k(dayEnd) + '" ' + loop + '/></text>';

// Legend
h += '<g ' + FONT + ' font-size="5" font-weight="600" fill="' + C.ink + '">' +
  '<rect x="6" y="146" width="58" height="10" rx="3" fill="' + C.card + '" opacity=".9"/>' +
  '<line x1="11" y1="151" x2="21" y2="151" stroke="' + C.alert + '" stroke-width="1.4"/>' +
  '<text x="24" y="152.8">Deadhead miles</text></g>';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 160" width="960" height="640" role="img"' +
  ' aria-label="Animated map: the optimizer\'s Level 1 day in Roll-off Rush, with two trucks running deliveries, removals and swaps between the yard, a transfer station and a county landfill">' +
  h + '</svg>\n';
const out = path.join(__dirname, '..', 'img', 'routes.svg');
fs.writeFileSync(out, svg);
console.log('wrote ' + path.relative(process.cwd(), out) + ' (' + Math.round(svg.length / 1024) + ' KB, ' +
  sims.length + ' trucks, day ' + E.clock(dayStart) + ' to ' + E.clock(dayEnd) + ', profit ' + E.money(score.profit) + ')');
