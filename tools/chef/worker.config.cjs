const c = require("./webpack.config.js"), webpack = require("webpack"), fs = require("fs"), path = require("path");
const entry = {};
for (const f of fs.readdirSync("src/core/config/modules")) if (f !== "Default.mjs" && f !== "OpModules.mjs") entry["modules/" + f.split(".")[0]] = path.resolve("src/core/config/modules/" + f);
module.exports = { ...c, mode: "production", target: "webworker", entry: { ChefWorker: "./src/core/ChefWorker.js", ...entry },
  output: { ...c.output, path: "/tmp/v6/chef", filename: "[name].js" },
  plugins: [...c.plugins.filter(p => !/Compression|MiniCss|Copy/.test(p.constructor.name)), new webpack.DefinePlugin({ COMPILE_TIME: '""', COMPILE_MSG: '""', PKG_VERSION: '"11.7.0"' })],
  performance: { hints: false } };
