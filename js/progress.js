/*
 * Roll-off Rush — a player's progress: stars per board, the daily streak and a
 * career rank. Pure functions, no DOM and no storage, so the same rules run in
 * the browser (window.DispatchProgress) and in Node tests.
 *
 * Nothing here knows who the player is. The record is a handful of numbers
 * that game.js keeps in the player's own browser.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DispatchProgress = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Percent of the optimizer's profit that earns one, two and three stars.
  const STAR_AT = [70, 90, 95];

  // Career ranks, by the share of all level stars earned. Lowest first.
  const RANKS = [
    { name: 'New hire', share: 0 },
    { name: 'Trainee', share: 0.01 },
    { name: 'Dispatcher', share: 1 / 3 },
    { name: 'Senior dispatcher', share: 2 / 3 },
    { name: 'Lead dispatcher', share: 1 },
  ];

  function stars(pct) {
    return STAR_AT.filter((at) => pct >= at).length;
  }

  // Percent is rounded before it is graded, so a star is earned half a point early.
  function profitForStar(n, bestProfit) {
    return Math.ceil((bestProfit * (STAR_AT[n - 1] - 0.5)) / 100);
  }

  /*
   * What the next star takes: { star, dollars } where dollars is how much more
   * profit the day needs. null once all three are earned.
   */
  function nextStar(profit, bestProfit) {
    for (let n = 1; n <= STAR_AT.length; n++) {
      const need = profitForStar(n, bestProfit) - profit;
      if (need > 0) return { star: n, dollars: Math.ceil(need) };
    }
    return null;
  }

  // A whole number for the player's local calendar day, so yesterday is today - 1.
  function dayNumber(date) {
    return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 864e5);
  }

  function empty() {
    return {
      v: 1,
      boards: {}, // levelId -> { pct, profit, plays }
      daily: { day: null, pct: 0, streak: 0, bestStreak: 0, bestPct: 0, plays: 0 },
      totals: { days: 0, jobs: 0, chains: 0 },
    };
  }

  /*
   * Add one finished day to the record and return the new record.
   * run: { boardId, daily, custom, day, pct, profit, jobs, chains }
   * A level keeps its best day. The daily board keeps today's best and a streak
   * of calendar days in a row it was played. A board a player built counts
   * toward the totals only: anyone can build an easy one, so it earns no rank.
   */
  function record(progress, run) {
    for (const k of ['pct', 'profit', 'jobs', 'chains']) {
      if (!Number.isFinite(run[k])) throw new Error('A finished day needs a number for ' + k + ', got ' + run[k]);
    }
    const p = JSON.parse(JSON.stringify(progress));
    p.totals.days += 1;
    p.totals.jobs += run.jobs;
    p.totals.chains += run.chains;
    if (run.custom) return p;
    if (run.daily) {
      if (!Number.isInteger(run.day)) throw new Error('A daily board needs its day number, got ' + run.day);
      const d = p.daily;
      if (d.day === run.day) {
        d.pct = Math.max(d.pct, run.pct);
      } else {
        d.streak = d.day === run.day - 1 ? d.streak + 1 : 1;
        d.day = run.day;
        d.pct = run.pct;
      }
      d.plays += 1;
      d.bestStreak = Math.max(d.bestStreak, d.streak);
      d.bestPct = Math.max(d.bestPct, run.pct);
      return p;
    }
    if (!run.boardId) throw new Error('A finished day needs the board it was played on');
    const b = p.boards[run.boardId] || { pct: -Infinity, profit: -Infinity, plays: 0 };
    p.boards[run.boardId] = {
      pct: Math.max(b.pct, run.pct),
      profit: Math.max(b.profit, Math.round(run.profit)),
      plays: b.plays + 1,
    };
    return p;
  }

  // The streak as of today: it is still alive if the daily was played today or yesterday.
  function streak(progress, today) {
    const d = progress.daily;
    return d.day != null && today - d.day <= 1 ? d.streak : 0;
  }

  /*
   * Where the player stands. levels is the list of level ids that count
   * toward rank; the daily board shows on the card but earns no rank.
   */
  function career(progress, levels, today) {
    const boards = levels.map((id) => {
      const b = progress.boards[id];
      return { id, played: !!b, pct: b ? b.pct : 0, profit: b ? b.profit : 0, stars: b ? stars(b.pct) : 0 };
    });
    const earned = boards.reduce((s, b) => s + b.stars, 0);
    const max = levels.length * STAR_AT.length;
    const needs = (r) => Math.max(r.share > 0 ? 1 : 0, Math.ceil(r.share * max - 1e-9));
    let at = 0;
    RANKS.forEach((r, i) => { if (earned >= needs(r)) at = i; });
    const next = RANKS[at + 1];
    return {
      rank: RANKS[at].name,
      nextRank: next ? { name: next.name, stars: needs(next) - earned } : null,
      stars: earned,
      maxStars: max,
      boards,
      beaten: boards.filter((b) => b.played && b.pct >= 100).length,
      streak: streak(progress, today),
      playedToday: progress.daily.day === today,
      todayPct: progress.daily.day === today ? progress.daily.pct : 0,
      daily: progress.daily,
      totals: progress.totals,
    };
  }

  return { STAR_AT, RANKS, stars, profitForStar, nextStar, dayNumber, empty, record, streak, career };
});
