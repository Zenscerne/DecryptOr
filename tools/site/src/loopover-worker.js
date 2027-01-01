// Runs the Loopover search off the main thread, so a long solve never freezes
// the page and can be cancelled (the page terminates this worker).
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
  importScripts("/tools/loopover-solver.js");
  const solveJob = self.module.exports.solveJob;

  self.onmessage = function (event) {
    const { id, rows, cols, grid, goal } = event.data;
    let last = 0;
    const onProgress = function (p) {
      const now = Date.now();
      if (now - last < 100) return;
      last = now;
      self.postMessage({ id, progress: p });
    };
    try {
      const result = solveJob(rows, cols, grid, { onProgress, goal });
      self.postMessage({ id, result });
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message ? err.message : err) });
    }
  };
})();
