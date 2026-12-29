"use strict";
// Shows output that is a page of its own, such as a chart. This frame can't
// reach the internet, the main page or the program.
addEventListener("message", e => {
  if (e.source !== parent) return;
  const out = document.getElementById("out");
  out.innerHTML = e.data;
  for (const old of out.querySelectorAll("script")) { // scripts put in as text don't run by themselves
    const s = document.createElement("script"); s.textContent = old.textContent; old.replaceWith(s);
  }
});
document.addEventListener("click", e => { if (e.target.closest("a")) e.preventDefault(); });
