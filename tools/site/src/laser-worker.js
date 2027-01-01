// Runs the Laser Mirror Solver off the main thread, so a long search never
// freezes the page and can be cancelled (the page terminates this worker).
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
  importScripts("/tools/laser-mirror-solver.js");
  const solveJob = self.module.exports.solveJob;

  self.onmessage = function (event) {
    const { id, job, budget } = event.data;
    let last = 0;
    let lastPhase = "";
    let lastChanges = -1;
    const onProgress = function (p) {
      const now = Date.now();
      // A new phase or bound is always shown; otherwise at most four updates a second.
      if (p.phase === lastPhase && p.changes === lastChanges && now - last < 250) return;
      last = now;
      lastPhase = p.phase;
      lastChanges = p.changes;
      self.postMessage({ id, progress: p });
    };
    try {
      const result = solveJob(job, { budget, onProgress });
      self.postMessage({ id, result });
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message ? err.message : err) });
    }
  };
})();
