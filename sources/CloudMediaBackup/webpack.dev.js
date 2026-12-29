const { merge } = require("webpack-merge");
const common = require("./webpack.common.js");

// Development build: readable code, source maps to debug in the
// browser console.
module.exports = merge(common, {
  mode: "development",
  devtool: "inline-source-map",
});
