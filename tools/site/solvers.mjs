// Compiles the solvers in src into out. Run it after changing one:
//
//   npm install --no-save @babel/standalone@7.29.0 && node tools/site/solvers.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const Babel = createRequire(path.join(process.cwd(), "x.js"))("@babel/standalone"), here = import.meta.dirname;
for (const f of fs.readdirSync(path.join(here, "src"))) {
  let text = fs.readFileSync(path.join(here, "src", f), "utf8");
  if (f.endsWith(".jsx")) text = `// Generated from ${f} by tools/site/solvers.mjs. Don't edit it.\n` + Babel.transform(text, { filename: f, presets: ["react", "typescript"], sourceMaps: false, compact: false }).code;
  // The workers are beside the solvers here, wherever the site is.
  fs.writeFileSync(path.join(here, "out", f.replace(/\.jsx$/, ".js")), text.replaceAll('"/tools/', '"'));
}
