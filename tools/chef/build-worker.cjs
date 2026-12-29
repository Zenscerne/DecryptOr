const webpack = require("webpack"), c = require("./worker.config.cjs");
webpack(c, (e, s) => { if (e) { console.error(e); process.exit(1); } console.log(s.toString({ all: false, errors: true, warnings: false, timings: true, assets: false }).slice(0, 4000)); });
