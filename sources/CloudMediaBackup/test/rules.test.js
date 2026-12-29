/** `npm test`: compilation of the rules, checked against the Stash schema. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { CONDITIONS } = require("./.build/conditions");
const { compile, imagesOf, fromStored, newRule, problem, summary, toStored, formatSize } = require("./.build/rules");

const schemaDir = path.join(__dirname, "../../stash-develop/graphql/schema/types");
const text = fs.readdirSync(schemaDir).map((f) => fs.readFileSync(path.join(schemaDir, f), "utf8")).join("\n");
const inputs = {}, enums = {};
for (const [, kind, name, body] of text.matchAll(/^(input|enum) (\w+) \{\n([\s\S]*?)^\}/gm)) {
  const clean = body.replace(/"""[\s\S]*?"""/g, "").replace(/"[^"\n]*"/g, "").replace(/#.*/g, "");
  if (kind === "enum") enums[name] = new Set(clean.match(/\b[A-Z][A-Z0-9_]*\b/g));
  else inputs[name] = Object.fromEntries([...clean.matchAll(/^\s*(\w+):\s*(\S+)/gm)].map((m) => [m[1], m[2]]));
}

/** Minimal GraphQL validation: fields, types, lists, enums, required values. */
function validate(value, type, at) {
  const required = type.endsWith("!");
  if (required) type = type.slice(0, -1);
  if (value === undefined || value === null) return assert(!required, `${at} manquant`);
  if (type.startsWith("[")) {
    assert(Array.isArray(value), `${at} : liste attendue`);
    return value.forEach((v, i) => validate(v, type.slice(1, -1), `${at}[${i}]`));
  }
  if (inputs[type]) {
    for (const key of Object.keys(value)) assert(inputs[type][key], `${at}.${key} absent de ${type}`);
    for (const [key, sub] of Object.entries(inputs[type])) validate(value[key], sub, `${at}.${key}`);
    return;
  }
  if (enums[type]) return assert(enums[type].has(value), `${at} : ${value} absent de ${type}`);
  if (type === "Int") return assert(Number.isInteger(value), `${at} : entier attendu`);
  if (type === "Boolean") return assert.strictEqual(typeof value, "boolean", at);
  assert(["String", "ID"].includes(type), `unhandled type ${type}`);
  assert.strictEqual(typeof value, "string", at);
}

const rule = (conditions, extra) => ({ ...newRule("include"), conditions, ...extra });
const cond = (type, value) => ({ type, value });
const tests = {
  "summary of a rule"() {
    const names = { "Performer:1": "Ann", "Performer:2": "Bea", "Studio:7": "Acme" };
    const all = (...conditions) => summary(rule(conditions), names);
    assert.deepStrictEqual(all(cond("performer_rating", { op: "eq", n: 5 }), cond("performer_favorite", "yes")),
      ["Performer rating: exactly 5 stars", "Favorite performer: yes"]);
    assert.deepStrictEqual(all(cond("performers", { ids: ["1", "2"], all: false }), cond("studios", { ids: ["7"], deep: true })),
      ["Performer: Ann or Bea", "Studio: Acme"]);
    assert.deepStrictEqual(all(cond("performers", { ids: ["1", "2"], all: true })), ["Performer: Ann and Bea"]);
    assert.deepStrictEqual(all(cond("performers", { ids: ["1", "2", "3", "4", "5"] })), ["Performer: Ann, Bea, #3 or 2 more"]);
    assert.deepStrictEqual(all(cond("resolution", "FULL_HD"), cond("path", " /a/ "), cond("tags", { ids: [] })),
      ["Resolution of at least 1080p", "Path contains /a/", "Tag..."]);
    assert.deepStrictEqual(all(cond("performer_gender", ["MALE", "FEMALE"]), cond("date", { from: "2024-01-01", to: "" })),
      ["Performer gender: female or male", "Release date: from 2024-01-01"]);
    assert.deepStrictEqual(summary(rule([]), {}), ["Whole library"]);
    assert.deepStrictEqual(all(cond("file_size", { n: 2.5 }), cond("file_size_max", { n: 20 })), ["Files larger than 2.5 GiB", "Files smaller than 20 GiB"]);
    // No condition may break the summary, even one that was just added.
    for (const c of CONDITIONS) assert(all(cond(c.type, c.initial))[0].length > 3, c.type);
  },
  "every condition gives a valid filter"() {
    const filled = { ids: ["1"], text: "abc" };
    let checked = 0;
    for (const c of CONDITIONS) {
      const base = c.editor.as === "items" ? { ...c.initial, ids: filled.ids }
        : c.editor.as === "text" ? filled.text
        : c.editor.as === "dates" ? { from: "2024-01-01", to: "" } : c.initial;
      const values = [c.editor.multi ? c.editor.choices.map((x) => x[0]) : base];
      if (c.editor.as === "choice" && !c.editor.multi) values.push(...c.editor.choices.map((x) => x[0]));
      if (base && base.op) values.push({ ...base, op: "lte" });
      if (base && base.op && !c.editor.noExact) values.push({ ...base, op: "eq" });
      if (c.editor.as === "dates") values.push({ from: "", to: "2024-01-01" }, { from: "2024-01-01", to: "2024-02-01" });
      for (const value of values) {
        const r = rule([cond(c.type, value)], { kinds: c.kinds });
        assert.strictEqual(problem(r), null, c.type);
        const filters = compile(r);
        if (filters.scene) validate(filters.scene, "SceneFilterType", c.type);
        if (filters.gallery) {
          validate(filters.gallery, "GalleryFilterType", c.type);
          validate(imagesOf(filters.gallery), "ImageFilterType", c.type);
        }
        checked++;
      }
    }
    assert(checked > 50);
  },
  "condition types are unique"() {
    assert.strictEqual(new Set(CONDITIONS.map((c) => c.type)).size, CONDITIONS.length);
  },
  "exactly 5 stars"() {
    const filter = { performers_filter: { rating100: { value: 100, modifier: "EQUALS" } } };
    assert.deepStrictEqual(compile(rule([cond("performer_rating", { op: "eq", n: 5 })])), { scene: filter, gallery: filter });
  },
  "rule without conditions: flagged, never taken for the whole library"() {
    const old = fromStored({ name: "x", action: "include", enabled: true, filters: { scene: { organized: true } } });
    assert(problem(old).includes("written by hand"));
    assert.deepStrictEqual([old.kinds, summary(old, {})], [["scene"], ["written by hand"]]);
  },
  "4.5 stars or more starts at 90"() {
    const f = compile(rule([cond("performer_rating", { op: "gte", n: 4.5 })])).scene;
    assert.deepStrictEqual(f.performers_filter.rating100, { value: 89, modifier: "GREATER_THAN" });
  },
  "the performer conditions target the same person"() {
    const f = compile(rule([cond("performer_favorite", "yes"), cond("performer_rating", { op: "eq", n: 5 })])).scene;
    assert.deepStrictEqual(f, {
      performers_filter: { filter_favorites: true, rating100: { value: 100, modifier: "EQUALS" } },
    });
  },
  "favorite: no means no favorite at all, and keeps the items without a studio"() {
    const no = compile(rule([cond("performer_favorite", "no"), cond("studio_favorite", "no"), cond("performer_rating", { op: "eq", n: 5 })]));
    for (const [kind, type] of [["scene", "SceneFilterType"], ["gallery", "GalleryFilterType"]]) {
      validate(no[kind], type, kind);
      assert.strictEqual(no[kind].performer_favorite, false);
      assert.deepStrictEqual(no[kind].AND, { studios_filter: { favorite: false }, OR: { studios: { modifier: "IS_NULL" } } });
    }
  },
  "compiling does not change the rule"() {
    const r = rule([cond("performer_favorite", "yes"), cond("performer_rating", { op: "eq", n: 5 })]);
    const before = JSON.stringify(r);
    compile(r); compile(r);
    assert.strictEqual(JSON.stringify(r), before);
  },
  "incomplete inputs are flagged"() {
    for (const [r, word] of [
      [rule([], { kinds: [] }), "scenes"], [rule([cond("play_count", { op: "gte", n: 1 })]), "galleries"],
      [rule([cond("tags", { ids: [], deep: true })]), "item"], [rule([cond("rating", { op: "gte", n: 6 })]), "rating"],
      [rule([cond("path", "a"), cond("not_path", "b")]), "combined"], [rule([cond("file_size", { n: 0 })]), "size"], [rule([cond("file_size", { n: 5 }), cond("file_size_max", { n: 5 })]), "both sizes"],
      [{ ...newRule("exclude") }, "exclude"], [rule([cond("date", { from: "2024-02-01", to: "2024-01-01" })]), "reversed"],
    ]) assert(problem(r)?.includes(word), `${word} / ${problem(r)}`);
    assert.strictEqual(problem(rule([])), null);
  },
  "saving keeps the size"() {
    const size = [cond("file_size", { n: 4.7 })];
    const r = toStored({ ...newRule("exclude"), conditions: size }, 2);
    assert.deepStrictEqual([r.name, r.larger_than, r.filters], ["Rule 3", 5046586573, { scene: {}, gallery: {} }]);
    assert.strictEqual(problem(r), null);
    assert(!("larger_than" in toStored({ ...r, conditions: [cond("organized", "yes")] }, 0)));
  },
  "size of galleries without conditions: never an empty sub-filter"() {
    const filter = imagesOf({});
    validate(filter, "ImageFilterType", "images");
    assert(Object.keys(filter.galleries_filter).length);
    validate(imagesOf({ AND: { organized: true }, is_zip: false }), "ImageFilterType", "images des dossiers");
  },
  "half-typed date: flagged, never sent"() {
    const { check } = CONDITIONS.find((c) => c.type === "date");
    for (const from of ["2024", "2024-13-01", "01/02/2024"]) assert(check({ from, to: "" }), from);
    assert.strictEqual(check({ from: "2024-02-01", to: "" }), null);
  },
  "sizes"() {
    assert.deepStrictEqual([0, 1023, 730e6, 20 * 2 ** 30, 10 * 2 ** 40, 4.89e12].map(formatSize), ["0 B", "1,023 B", "696 MiB", "20 GiB", "10 TiB", "4.4 TiB"]);
  },
};
let failed = 0;
for (const [name, test] of Object.entries(tests)) {
  try { test(); console.log("ok   ", name); } catch (e) { failed++; console.log("ECHEC", name, "\n", e.message); }
}
process.exit(failed ? 1 : 0);
