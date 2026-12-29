const CopyPlugin = require("copy-webpack-plugin");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
const fs = require("fs");
const path = require("path");
const webpack = require("webpack");

/**
 * The plugin id. Stash derives it from the name of the .yml file, and it is also the key
 * under which it stores the settings (configuration.plugins.<id>).
 * It must stay identical to PLUGIN_ID in src/helpers/gql.ts.
 */
const pluginID = "CloudMediaBackup";

/** Gets a top-level field of the .yml without depending on a YAML parser. */
function ymlField(yml, field) {
  const m = yml.match(new RegExp(`^${field}:\\s*(.+)$`, "m"));
  return m ? m[1].trim().replace(/^"(.*)"$/, "$1") : "";
}

/**
 * Identification banner at the top of the shipped files (name, version, and the url if the
 * .yml declares one, otherwise it is simply left out). Single source: src/source.yml, so the
 * version shown by Stash and the one in the shipped file cannot differ.
 */
const sourceYml = fs.readFileSync(
  path.resolve(__dirname, "src/source.yml"),
  "utf8",
);
const url = ymlField(sourceYml, "url");
const banner =
  `/*! ${ymlField(sourceYml, "name")} v${ymlField(sourceYml, "version")}` +
  (url ? ` — ${url}` : "") +
  " */";

/**
 * Puts the banner at the top of the generated .js and .css files.
 *
 * Why not webpack.BannerPlugin: it adds the banner at the ADDITIONS stage, so BEFORE the
 * minifiers (OPTIMIZE_SIZE stage). Terser then sees a /*! comment and, by default, extracts
 * it to a CloudMediaBackup.js.LICENSE.txt: one more file to ship, and the banner is gone
 * from the bundle.
 *
 * Writing at the REPORT stage puts us after all the minifiers: the text is added as is and
 * nobody touches it. No line break after it, since a comment is a token that can sit right
 * against the code that follows.
 */
class PrependBannerPlugin {
  constructor(text) {
    this.text = text;
  }

  apply(compiler) {
    const { Compilation, sources } = webpack;
    compiler.hooks.thisCompilation.tap("PrependBanner", (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: "PrependBanner", stage: Compilation.PROCESS_ASSETS_STAGE_REPORT },
        (assets) => {
          for (const name of Object.keys(assets)) {
            if (!/\.(js|css)$/.test(name)) continue;
            compilation.updateAsset(
              name,
              (old) => new sources.ConcatSource(this.text, old),
            );
          }
        },
      );
    });
  }
}

module.exports = {
  entry: "./src/main.tsx",
  output: {
    filename: pluginID + ".js",
    path: path.resolve(__dirname, "dist", pluginID),
    clean: true,
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        use: "ts-loader",
        exclude: /node_modules/,
      },
      {
        test: /\.scss$/i,
        use: [
          MiniCssExtractPlugin.loader,
          "css-loader",
          {
            loader: "sass-loader",
            options: { api: "modern-compiler" },
          },
        ],
      },
    ],
  },
  plugins: [
    new CopyPlugin({
      patterns: [
        { from: "src/source.yml", to: pluginID + ".yml" },
        { from: "backend", to: "backend", globOptions: { ignore: ["**/__pycache__/**"] } },
        { from: "README.md", to: "README.md" },
      ],
    }),
    new MiniCssExtractPlugin({ filename: pluginID + ".css" }),
    new PrependBannerPlugin(banner),
  ],
  resolve: {
    extensions: [".tsx", ".ts", ".js"],
  },
};
