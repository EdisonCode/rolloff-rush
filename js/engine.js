/*
 * Roll-off Rush — dispatch engine.
 *
 * Pure functions, no DOM. Runs in the browser (window.DispatchEngine) and in
 * Node (require('./js/engine.js')) so the same rules are tested and played.
 *
 * The cost model mirrors the yardstick used to grade real dispatch plans:
 * straight-line distance x a road factor, at an average speed. Drivers are
 * paid for the shift; miles, tip fees, overtime and broken promises cost extra.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DispatchEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RULES = {
    mph: 25,
    roadFactor: 1.3,
    shiftStart: 7 * 60,
    shiftEnd: 17 * 60,
    truckPerHour: 90, // driver, truck and insurance, for every minute the truck is out
    overtimePerMin: 1, // $60/hr past 5pm
    costPerMile: 2.75, // fuel, tires, wear
    siteMin: { D: 20, P: 20, E: 25, R: 20 },
    returnMin: 5, // setting the emptied can back down on a dump and return
    longSwapMin: 15, // a long swap: shuffling the cans so the empty sits where the full one was
    yardMin: 15,
    dumpMin: 15,
    revenue: { D: 325, P: 650, E: 700, R: 600 },
    latePenalty: 100,
  };

  const MAP = { w: 24, h: 16 }; // miles

  const FACILITIES = {
    yard: { id: 'Y', name: 'Yard', x: 6, y: 9 },
    dumps: [
      { id: 'T', name: 'Transfer station', short: 'Transfer', x: 11, y: 4.5, fee: 145, wait: 5 },
      { id: 'C', name: 'County landfill', short: 'County', x: 21.5, y: 12.5, fee: 95, wait: 20 },
    ],
  };

  // Haulers name these differently: a removal is also called a final or a final pickup.
  const TYPE_NAMES = { D: 'Delivery', P: 'Removal (final)', E: 'Swap', R: 'Dump & return' };

  const TYPE_HELP = {
    D: 'Drop an empty can at the site.',
    P: 'Haul the full can to a dump. It does not go back; the truck leaves the dump with an empty.',
    E: 'Bring an empty can, take the full one to a dump. The truck leaves the dump with an empty.',
    R: 'Take the full can to a dump and bring the same can back. The truck leaves with nothing on it.',
  };

  const LONG_SWAP_HELP = 'A long swap: the empty has to sit exactly where the full one was, so the cans get shuffled. ' +
    '15 minutes more on site.';

  const LABELS = [
    'Roof tear-off', 'Kitchen remodel', 'Estate cleanout', 'Garage cleanout',
    'New build', 'Bathroom gut', 'Yard waste', 'Concrete demo', 'Deck removal',
    'Office move', 'Storm debris', 'Flooring job', 'Shed teardown', 'Basement cleanout',
  ];

  const LEVELS = [
    {
      id: 'level-1', number: 1, name: 'First shift', seed: 1101,
      lesson: 'Chain it. After a removal or swap is dumped, the truck is carrying an empty can. ' +
        'Send it straight to a delivery of the same size and skip the trip back to the yard.',
      trucks: 2, jobs: 14, sizes: [20, 30], mix: { D: 0.45, P: 0.4, E: 0.15 },
      windows: 0, eastBias: 0, gap: 6, hold: 90,
    },
    {
      id: 'level-2', number: 2, name: 'Two dumps', seed: 2202,
      lesson: 'Pick your dump. The transfer station is close but $145 a load. ' +
        'County is $95 but out east with a 20 minute line. Tap a removal, swap or dump and return on a truck to change its dump.',
      trucks: 2, jobs: 12, sizes: [20, 30], mix: { D: 0.35, P: 0.35, E: 0.24, R: 0.06 },
      windows: 0, eastBias: 0.5, gap: 6, hold: 75,
    },
    {
      id: 'level-3', number: 3, name: 'Clock is ticking', seed: 3303,
      lesson: 'Promises count. AM jobs must be reached by noon, PM jobs not before noon. ' +
        'A late arrival costs $100 and a customer.',
      trucks: 3, jobs: 16, sizes: [20, 30, 40], mix: { D: 0.4, P: 0.3, E: 0.24, R: 0.06 },
      windows: 0.45, eastBias: 0.25, gap: 6, hold: 60,
    },
    {
      id: 'level-4', number: 4, name: 'Close to the dump', seed: 4404,
      lesson: 'Swap or dump and return? A swap needs an empty from the yard. A dump and return takes the full can ' +
        'to the dump and sets it back down, with no empty to fetch. Close to a dump, and on a long swap most of all, ' +
        'the dump and return usually wins. Tap a swap on a truck to choose.',
      trucks: 2, jobs: 12, sizes: [20, 30], mix: { D: 0.25, P: 0.15, E: 0.6 },
      windows: 0, eastBias: 0, nearDump: 0.7, longSwaps: 0.8, gap: 6, hold: 75,
    },
  ];

  const DAILY = {
    id: 'daily', number: 0, name: 'Daily board',
    lesson: 'Everything at once: chains, dumps and time windows. Same board for everyone today.',
    trucks: 3, jobs: 16, sizes: [20, 30, 40], mix: { D: 0.4, P: 0.3, E: 0.24, R: 0.06 },
    windows: 0.35, eastBias: 0.25, longSwaps: 0.4, gap: 4, hold: 28,
  };

  // ---------- helpers ----------

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  function roadMiles(a, b, rules) {
    return Math.hypot(a.x - b.x, a.y - b.y) * rules.roadFactor;
  }

  function driveMin(a, b, rules) {
    return (roadMiles(a, b, rules) / rules.mph) * 60;
  }

  function clock(min) {
    const m = Math.round(min);
    const h = Math.floor(m / 60);
    const mm = String(m % 60).padStart(2, '0');
    const h12 = ((h + 11) % 12) + 1;
    return h12 + ':' + mm + (h < 12 || h === 24 ? 'am' : 'pm');
  }

  // Thirds of the map, the way a dispatcher would say where a job is.
  function areaName(p) {
    const col = p.x < MAP.w / 3 ? 'west' : p.x < (MAP.w * 2) / 3 ? '' : 'east';
    const row = p.y < MAP.h / 3 ? 'north' : p.y < (MAP.h * 2) / 3 ? '' : 'south';
    if (!col && !row) return 'Central';
    if (!row) return col[0].toUpperCase() + col.slice(1) + ' side';
    if (!col) return row[0].toUpperCase() + row.slice(1) + ' side';
    return row[0].toUpperCase() + row.slice(1) + col;
  }

  function nearestDump(job, rules) {
    rules = rules || RULES;
    let best = FACILITIES.dumps[0];
    for (const d of FACILITIES.dumps) if (driveMin(job, d, rules) < driveMin(job, best, rules)) best = d;
    return best.id;
  }

  function dumpById(id) {
    const d = FACILITIES.dumps.find((x) => x.id === id);
    if (!d) throw new Error('Unknown dump site: ' + id);
    return d;
  }

  // ---------- scenarios ----------

  function pickWeighted(rng, weights) {
    const keys = Object.keys(weights);
    const total = keys.reduce((s, k) => s + weights[k], 0);
    let r = rng() * total;
    for (const k of keys) {
      r -= weights[k];
      if (r <= 0) return k;
    }
    return keys[keys.length - 1];
  }

  function makeScenario(level, seedOverride) {
    if (!level) throw new Error('makeScenario needs a level');
    const seed = seedOverride != null ? seedOverride : level.seed;
    const rng = mulberry32(seed);
    const keepOut = [FACILITIES.yard].concat(FACILITIES.dumps);
    const jobs = [];
    for (let i = 0; i < level.jobs; i++) {
      let x, y, tries = 0;
      do {
        x = 1 + rng() * (MAP.w - 2);
        if (rng() < level.eastBias) x = MAP.w / 2 + rng() * (MAP.w / 2 - 1);
        y = 1 + rng() * (MAP.h - 2);
        tries++;
        if (level.nearDump && rng() < level.nearDump) {
          // a ring around one of the dumps, close enough that a dump and return is worth weighing
          const near = level.nearDumps || FACILITIES.dumps.map((f) => f.id);
          const d = dumpById(near[Math.floor(rng() * near.length)]);
          const a = rng() * Math.PI * 2, r = 1.4 + rng() * 1.4;
          x = Math.min(MAP.w - 1, Math.max(1, d.x + Math.cos(a) * r));
          y = Math.min(MAP.h - 1, Math.max(1, d.y + Math.sin(a) * r));
        }
      } while (tries < 50 && keepOut.concat(jobs).some((p) => Math.hypot(p.x - x, p.y - y) < 1.4));
      const type = pickWeighted(rng, level.mix);
      const size = level.sizes[Math.floor(rng() * level.sizes.length)];
      let win = null;
      if (rng() < level.windows) {
        win = rng() < 0.5
          ? { label: 'AM', from: RULES.shiftStart, to: 12 * 60 }
          : { label: 'PM', from: 12 * 60, to: RULES.shiftEnd };
      }
      // drawn only on levels that deal long swaps, so the older levels keep their boards
      const long = !!(level.longSwaps && type === 'E' && rng() < level.longSwaps);
      jobs.push({
        id: 'J' + (i + 1),
        type, size, long,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        win,
        label: LABELS[Math.floor(rng() * LABELS.length)],
        arriveAt: 1 + i * level.gap,
      });
    }
    const jobById = {};
    for (const j of jobs) jobById[j.id] = j;
    return {
      levelId: level.id,
      seed,
      trucks: level.trucks,
      hold: level.hold,
      jobs,
      jobById,
      yard: FACILITIES.yard,
      dumps: FACILITIES.dumps,
    };
  }

  function dailySeed(date) {
    const d = date || new Date();
    const key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    return hashString('daily:' + key);
  }

  // ---------- simulation ----------

  /*
   * Run one truck's ordered list of jobs and return everything that happened.
   * items: [{ jobId, dump }] where dump is 'T', 'C' or null (pick the cheapest).
   * The truck carries at most one can. Yard and dump trips are inserted for it.
   * Deliveries and swaps need an empty can on the truck; removals and dump and
   * returns need the truck empty-handed. A swap item with dr: true is run as a
   * dump and return: the dispatcher's call, and the customer pays for a swap either way.
   */
  function simulateTruck(scn, items, rules) {
    rules = rules || RULES;
    const legs = [];
    const stops = [];
    let loc = scn.yard;
    let t = rules.shiftStart;
    let can = null; // { size, full }
    let fromDump = false;
    let miles = 0, deadMiles = 0, fees = 0, chains = 0, revenue = 0, yardTrips = 0;
    const late = [];

    function drive(to, productive) {
      const m = roadMiles(loc, to, rules);
      if (m === 0) return;
      const min = (m / rules.mph) * 60;
      legs.push({ from: { x: loc.x, y: loc.y }, to: { x: to.x, y: to.y }, t0: t, t1: t + min, miles: m, dead: !productive });
      miles += m;
      if (!productive) deadMiles += m;
      t += min;
      loc = to;
    }

    function stop(kind, at, dur, extra) {
      stops.push(Object.assign({ kind, x: at.x, y: at.y, t0: t, t1: t + dur }, extra || {}));
      t += dur;
    }

    function goToYard(leaveWithSize) {
      drive(scn.yard, false);
      stop('yard', scn.yard, rules.yardMin);
      yardTrips++;
      can = leaveWithSize ? { size: leaveWithSize, full: false } : null;
      fromDump = false;
    }

    function runAs(item) {
      const job = scn.jobById[item.jobId];
      if (!job) throw new Error('Unknown job in route: ' + item.jobId);
      if (!item.dr) return job.type;
      if (job.type !== 'E') throw new Error('Job ' + job.id + ' is a ' + TYPE_NAMES[job.type] + ': only a swap can be run as a dump and return');
      return 'R';
    }

    function chooseDump(job, how, next, nextHow) {
      let target = scn.yard;
      if (how === 'R') target = job;
      else if (next && (nextHow === 'D' || nextHow === 'E') && next.size === job.size) target = next;
      let best = null, bestCost = Infinity;
      for (const d of scn.dumps) {
        const min = driveMin(loc, d, rules) + d.wait + rules.dumpMin + driveMin(d, target, rules);
        const miles = roadMiles(loc, d, rules) + roadMiles(d, target, rules);
        const cost = d.fee + miles * rules.costPerMile + min * 0.5; // time is capacity: break near-ties toward the quicker dump
        if (cost < bestCost) { bestCost = cost; best = d; }
      }
      return best;
    }

    for (let i = 0; i < items.length; i++) {
      const how = runAs(items[i]);
      const job = scn.jobById[items[i].jobId];
      const needsEmpty = how === 'D' || how === 'E';
      let chained = false;
      if (needsEmpty) {
        if (can && !can.full && can.size === job.size) chained = fromDump;
        else goToYard(job.size);
      } else if (can) {
        goToYard(null);
      }
      if (chained) chains++;
      drive(job, needsEmpty);
      if (job.win && t < job.win.from) stop('wait', job, job.win.from - t, { jobId: job.id });
      const arrive = t;
      const isLate = !!(job.win && arrive > job.win.to);
      if (isLate) late.push(job.id);
      const siteMin = rules.siteMin[how] + (how === 'E' && job.long ? rules.longSwapMin : 0);
      stop('job', job, siteMin, { jobId: job.id, arrive, late: isLate, chained, dr: how === 'R' && job.type === 'E' });
      revenue += rules.revenue[job.type];
      fromDump = false;
      if (job.type === 'D') { can = null; continue; }

      const nextItem = items[i + 1];
      const next = nextItem ? scn.jobById[nextItem.jobId] : null;
      const d = items[i].dump ? dumpById(items[i].dump) : chooseDump(job, how, next, nextItem && runAs(nextItem));
      drive(d, true);
      stop('dump', d, d.wait + rules.dumpMin, { dump: d.id, jobId: job.id });
      fees += d.fee;
      if (how === 'R') {
        drive(job, true);
        stop('return', job, rules.returnMin, { jobId: job.id });
        can = null;
        continue;
      }
      can = { size: job.size, full: false };
      fromDump = true;
    }

    if (items.length) {
      drive(scn.yard, false);
      stop('home', scn.yard, 0);
    }

    const workMin = t - rules.shiftStart;
    const overtimeMin = Math.max(0, t - rules.shiftEnd);
    const truckCost = (workMin / 60) * rules.truckPerHour + overtimeMin * rules.overtimePerMin + miles * rules.costPerMile;
    const lateCost = late.length * rules.latePenalty;
    return {
      legs, stops, end: t, workMin, overtimeMin,
      miles, deadMiles, fees, chains, yardTrips, late,
      revenue, truckCost, lateCost,
      profit: revenue - truckCost - fees - lateCost,
    };
  }

  /*
   * Score a whole board. plan.routes is one item list per truck.
   * Any job not on a truck is a missed call: no revenue.
   */
  function scorePlan(scn, plan, rules) {
    rules = rules || RULES;
    const seen = new Set();
    for (const r of plan.routes) {
      for (const it of r) {
        if (seen.has(it.jobId)) throw new Error('Job ' + it.jobId + ' is on the board twice');
        seen.add(it.jobId);
      }
    }
    const trucks = plan.routes.map((r) => simulateTruck(scn, r, rules));
    const missed = scn.jobs.filter((j) => !seen.has(j.id)).map((j) => j.id);
    const sum = (k) => trucks.reduce((s, x) => s + (Array.isArray(x[k]) ? x[k].length : x[k]), 0);
    const missedRevenue = missed.reduce((s, id) => s + rules.revenue[scn.jobById[id].type], 0);
    return {
      routes: plan.routes,
      trucks,
      missed,
      missedRevenue,
      revenue: sum('revenue'),
      truckCost: sum('truckCost'),
      fees: sum('fees'),
      lateCost: sum('lateCost'),
      lateCount: sum('late'),
      overtimeMin: sum('overtimeMin'),
      miles: sum('miles'),
      deadMiles: sum('deadMiles'),
      chains: sum('chains'),
      yardTrips: sum('yardTrips'),
      profit: sum('profit'),
    };
  }

  // ---------- optimizer ----------

  function cloneRoutes(routes) {
    return routes.map((r) => r.map((it) => (it.dr ? { jobId: it.jobId, dump: it.dump, dr: true } : { jobId: it.jobId, dump: it.dump })));
  }

  /*
   * Cheapest insertion from several shuffled starts, then a remove-and-reinsert
   * local search with dump-site flips. Small boards (10–20 jobs) solve in well
   * under a second, which is all a browser game needs.
   */
  function optimize(scn, opts) {
    opts = opts || {};
    const rules = opts.rules || RULES;
    const restarts = opts.restarts || 24;
    const rng = mulberry32(opts.seed != null ? opts.seed : scn.seed ^ 0x5bd1e995);
    const truckProfit = (r) => simulateTruck(scn, r, rules).profit;

    function bestInsertion(routes, profits, jobId) {
      // a swap can go in either way: as a swap or as a dump and return
      const ways = scn.jobById[jobId].type === 'E' ? [{ jobId, dump: null }, { jobId, dump: null, dr: true }] : [{ jobId, dump: null }];
      let best = null;
      for (let ti = 0; ti < routes.length; ti++) {
        const r = routes[ti];
        for (let pos = 0; pos <= r.length; pos++) {
          for (const item of ways) {
            const cand = r.slice(0, pos).concat([item], r.slice(pos));
            const delta = truckProfit(cand) - profits[ti];
            if (!best || delta > best.delta) best = { ti, cand, delta };
          }
        }
      }
      return best;
    }

    function improve(routes) {
      const profits = routes.map(truckProfit);
      let improved = true;
      let guard = 0;
      while (improved && guard++ < 40) {
        improved = false;
        // move each job (or a missed one) to its best spot
        for (const job of scn.jobs) {
          let ti = -1, pos = -1;
          routes.forEach((r, i) => { const p = r.findIndex((it) => it.jobId === job.id); if (p >= 0) { ti = i; pos = p; } });
          const currentValue = ti >= 0 ? profits[ti] : 0;
          let without = routes, withoutProfits = profits;
          if (ti >= 0) {
            without = routes.slice();
            without[ti] = routes[ti].filter((_, k) => k !== pos);
            withoutProfits = profits.slice();
            withoutProfits[ti] = truckProfit(without[ti]);
          }
          const removedGain = ti >= 0 ? withoutProfits[ti] - currentValue : 0;
          const ins = bestInsertion(without, withoutProfits, job.id);
          const insGain = ins ? ins.delta : -Infinity;
          if (ti >= 0) {
            // keep it, move it, or drop it if it only loses money
            if (removedGain + insGain > 0.01) {
              without[ins.ti] = ins.cand;
              withoutProfits[ins.ti] += ins.delta;
              routes.splice(0, routes.length, ...without);
              profits.splice(0, profits.length, ...withoutProfits);
              improved = true;
            } else if (removedGain > 0.01) {
              routes.splice(0, routes.length, ...without);
              profits.splice(0, profits.length, ...withoutProfits);
              improved = true;
            }
          } else if (insGain > 0.01) {
            routes[ins.ti] = ins.cand;
            profits[ins.ti] += ins.delta;
            improved = true;
          }
        }
        // try swaps as dump and returns, and back. A truck holding an empty cannot take a full can,
        // so one swap in a chain rarely flips alone: also try every swap on the truck, and every long one.
        for (let ti = 0; ti < routes.length; ti++) {
          const swaps = routes[ti].map((it, k) => k).filter((k) => scn.jobById[routes[ti][k].jobId].type === 'E');
          const groups = swaps.map((k) => [k]).concat([swaps, swaps.filter((k) => scn.jobById[routes[ti][k].jobId].long)]);
          for (const g of groups) {
            if (!g.length) continue;
            const cand = cloneRoutes([routes[ti]])[0];
            const on = !cand[g[0]].dr;
            for (const k of g) { if (on) cand[k].dr = true; else delete cand[k].dr; }
            const p = truckProfit(cand);
            if (p > profits[ti] + 0.01) { routes[ti] = cand; profits[ti] = p; improved = true; }
          }
        }
        // try each dump choice explicitly
        for (let ti = 0; ti < routes.length; ti++) {
          for (let k = 0; k < routes[ti].length; k++) {
            if (scn.jobById[routes[ti][k].jobId].type === 'D') continue;
            for (const choice of [null].concat(scn.dumps.map((d) => d.id))) {
              if (choice === routes[ti][k].dump) continue;
              const cand = cloneRoutes([routes[ti]])[0];
              cand[k].dump = choice;
              const p = truckProfit(cand);
              if (p > profits[ti] + 0.01) { routes[ti] = cand; profits[ti] = p; improved = true; }
            }
          }
        }
      }
      return routes;
    }

    let best = null, bestProfit = -Infinity;
    for (let r = 0; r < restarts; r++) {
      const order = scn.jobs.map((j) => j.id);
      for (let i = order.length - 1; i > 0; i--) {
        const k = Math.floor(rng() * (i + 1));
        [order[i], order[k]] = [order[k], order[i]];
      }
      const routes = Array.from({ length: scn.trucks }, () => []);
      const profits = routes.map(truckProfit);
      for (const id of order) {
        const ins = bestInsertion(routes, profits, id);
        if (ins && ins.delta > 0) { routes[ins.ti] = ins.cand; profits[ins.ti] += ins.delta; }
      }
      improve(routes);
      const p = scorePlan(scn, { routes }, rules).profit;
      if (p > bestProfit) { bestProfit = p; best = cloneRoutes(routes); }
    }
    // fix every dump choice so the board shows exactly where each load went
    const fixed = best.map((r) => {
      const sim = simulateTruck(scn, r, rules);
      const dumps = sim.stops.filter((s) => s.kind === 'dump');
      return r.map((it) => {
        const d = dumps.find((s) => s.jobId === it.jobId);
        return Object.assign({}, it, { dump: d ? d.dump : null });
      });
    });
    return { routes: fixed };
  }

  // ---------- coaching ----------

  function money(n) {
    const s = Math.round(Math.abs(n)).toLocaleString('en-US');
    return (n < 0 ? '-$' : '$') + s;
  }

  /*
   * Compare a player's board to the optimizer's and say, in dollars, where the
   * difference came from. Largest first.
   */
  function explain(scn, mine, theirs, rules) {
    rules = rules || RULES;
    const tips = [];
    const deadGap = mine.deadMiles - theirs.deadMiles;
    if (deadGap > 2) {
      tips.push({
        key: 'dead',
        dollars: deadGap * rules.costPerMile,
        title: Math.round(deadGap) + ' more empty miles',
        detail: theirs.chains > mine.chains
          ? 'The optimizer chained ' + theirs.chains + ' dumps straight into a same-size delivery; you chained ' + mine.chains + '. Every chain skips a yard run.'
          : 'Trucks drove to the yard or across town with no can to haul. Keep each truck working one side of the map.',
      });
    }
    const feeGap = mine.fees - theirs.fees;
    if (feeGap > 0) {
      tips.push({
        key: 'fees',
        dollars: feeGap,
        title: money(feeGap) + ' more in tip fees',
        detail: 'County takes a load for $' + dumpById('C').fee + ' against $' + dumpById('T').fee +
          ' at Transfer. For east-side loads the drive is worth it.',
      });
    }
    const lateGap = mine.lateCount - theirs.lateCount;
    if (lateGap > 0) {
      tips.push({
        key: 'late',
        dollars: lateGap * rules.latePenalty,
        title: lateGap + ' more late ' + (lateGap === 1 ? 'arrival' : 'arrivals'),
        detail: 'Put AM jobs early in a truck’s run and save PM jobs for after lunch.',
      });
    }
    const otGap = mine.overtimeMin - theirs.overtimeMin;
    if (otGap > 5) {
      tips.push({
        key: 'overtime',
        dollars: otGap * rules.overtimePerMin,
        title: Math.round(otGap) + ' more overtime minutes',
        detail: mine.trucks.some((t) => t.overtimeMin === 0)
          ? 'One truck ran long while another had room. Balance the board before 5pm.'
          : 'Every truck ran past 5pm. More chains and shorter dump runs bring them home sooner.',
      });
    }
    // swaps the player ran as swaps that would have paid more as dump and returns, priced on the player's own board
    if (mine.routes) {
      let count = 0, dollars = 0;
      mine.routes.forEach((r) => {
        const base = simulateTruck(scn, r, rules).profit;
        r.forEach((it, k) => {
          if (it.dr || scn.jobById[it.jobId].type !== 'E') return;
          const trial = r.map((x, m) => (m === k ? Object.assign({}, x, { dr: true }) : x));
          const gain = simulateTruck(scn, trial, rules).profit - base;
          if (gain > 1) { count++; dollars += gain; }
        });
      });
      if (count) {
        tips.push({
          key: 'dr',
          dollars,
          title: count + (count === 1 ? ' swap' : ' swaps') + ' would have paid more as a dump and return',
          detail: 'Close to a dump, taking the full can there and setting it back down beats fetching an empty from the yard, ' +
            'and a long swap’s shuffle makes the gap bigger. Tap a swap on a truck to switch it.',
        });
      }
    }
    const missGap = mine.missed.length - theirs.missed.length;
    if (missGap > 0) {
      tips.push({
        key: 'missed',
        dollars: mine.missedRevenue - theirs.missedRevenue,
        title: missGap + ' more missed ' + (missGap === 1 ? 'call' : 'calls'),
        detail: 'A call left waiting too long goes to another hauler. Place it first, tidy the board later.',
      });
    }
    tips.sort((a, b) => b.dollars - a.dollars);
    return tips;
  }

  function grade(mineProfit, bestProfit) {
    if (bestProfit <= 0) return { pct: 100, name: 'Dispatcher' };
    const pct = Math.round((mineProfit / bestProfit) * 100);
    const name = pct >= 100 ? 'Beat the machine'
      : pct >= 95 ? 'Senior dispatcher'
      : pct >= 90 ? 'Solid board'
      : pct >= 70 ? 'Learning the ropes'
      : 'Rough day';
    return { pct, name };
  }

  return {
    RULES, MAP, FACILITIES, LEVELS, DAILY, TYPE_NAMES, TYPE_HELP, LONG_SWAP_HELP, areaName,
    mulberry32, hashString, roadMiles, driveMin, clock, money,
    nearestDump, dumpById, makeScenario, dailySeed,
    simulateTruck, scorePlan, optimize, explain, grade,
  };
});
