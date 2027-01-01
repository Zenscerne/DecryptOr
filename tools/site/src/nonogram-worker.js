// Runs the Nonogram solver off the main thread, so a long search never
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
  importScripts("/tools/nonogram-solver.js");
  const solve = self.module.exports.solveNonogram;

  self.onmessage = function (event) {
    const { id, w, h, rowClues, colClues, known } = event.data;
    let last = 0;
    const onProgress = function (p) {
      const now = Date.now();
      if (now - last < 100) return;
      last = now;
      self.postMessage({ id, progress: p });
    };
    try {
      const result = solve(w, h, rowClues, colClues, { known: known || null, onProgress });
      self.postMessage({ id, result }, result.codes && result.codes.buffer ? [result.codes.buffer] : []);
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message ? err.message : err) });
    }
  };
})();
