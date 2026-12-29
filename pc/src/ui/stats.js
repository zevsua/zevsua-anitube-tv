// Watching statistics out of the saved places in episodes.
'use strict';
const Stats = (() => {
  const DAY = 864e5;
  const startOfDay = (t) => new Date(t).setHours(0, 0, 0, 0);
  const daysBack = (now, n) => { const d = new Date(startOfDay(now)); d.setDate(d.getDate() - n); return d.getTime(); };

  /** an episode counts on the day it was last watched; marked by hand (m) or without a date does not count */
  const views = (progress) => Object.values(progress).filter((p) => p.t > 1e11 && !p.m && p.dur > 0 && p.pos > 60000);
  const done = (p) => p.pos >= p.dur * 0.9;
  const sum = (list) => ({ ms: list.reduce((s, p) => s + (done(p) ? p.dur : Math.min(p.pos, p.dur)), 0), episodes: list.filter(done).length });

  function make(progress, now = Date.now()) {
    const all = views(progress);
    const since = (from) => sum(all.filter((p) => p.t >= from));
    const days = Array.from({ length: 30 }, (_, i) => {
      const a = daysBack(now, 29 - i), b = daysBack(now, 28 - i);
      return { from: a, ...sum(all.filter((p) => p.t >= a && p.t < b)) };
    });
    const months = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(now), a = new Date(d.getFullYear(), d.getMonth() - 11 + i, 1).getTime(), b = new Date(d.getFullYear(), d.getMonth() - 10 + i, 1).getTime();
      return { from: a, ...sum(all.filter((p) => p.t >= a && p.t < b)) };
    });
    return { week: since(daysBack(now, 6)), month: since(daysBack(now, 29)), year: since(daysBack(now, 364)), all: sum(all), days, months };
  }
  return { make, DAY };
})();
if (typeof module !== 'undefined') module.exports = Stats;
