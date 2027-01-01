// Runs the Slider Solver off the main thread, so a long search never freezes
// the page and can be cancelled (the page terminates this worker). The worker
// is kept between solves, so the 4x4 lookup tables it builds on the first
// 4x4 solve stay in memory for the rest of the visit.
//
// It loads the compiled tool file itself rather than a copy of the solver.
// That file expects the React and module globals support.js normally passes
// in; React is only touched by the component, which never renders here.
// Everything below stays inside a function, because the tool file's top-level
// names become globals of this worker and must not be declared twice.

(function () {
  self.React = {};
  self.module = { exports: {} };
  self.exports = self.module.exports;
  importScripts("/tools/slider-puzzle-solver.js");
  const solveJob = self.module.exports.solveJob;

  self.onmessage = function (event) {
    const { id, n, board, goal } = event.data;
    let last = 0;
    let lastPhase = "";
    const onProgress = function (p) {
      const now = Date.now();
      // A new phase is always shown; within one, at most ten updates a second.
      if (p.phase === lastPhase && now - last < 100) return;
      last = now;
      lastPhase = p.phase;
      self.postMessage({ id, progress: p });
    };
    try {
      const result = solveJob(n, board, goal, { onProgress });
      self.postMessage({ id, result });
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message ? err.message : err) });
    }
  };
})();
