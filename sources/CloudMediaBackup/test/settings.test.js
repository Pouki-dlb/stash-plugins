/** `npm test`: settings of the page, which the engine must keep accepting. */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { badgePlace, FIELDS, fieldProblem, GROUPS, summarize, formatMinutes, toForm, toSettings } = require("./.build/settings");

const field = (key) => FIELDS.find((f) => f.key === key);
const tests = {
  "same keys as the engine"() {
    const engine = fs.readFileSync(path.join(__dirname, "../backend/cloud_media_backup.py"), "utf8");
    assert.deepStrictEqual(FIELDS.filter((f) => f.type !== "choice").map((f) => f.key), [...engine.matchAll(/(?:string|number|raw\.get)\("(\w+)"/g)].map((m) => m[1]));
    for (const f of FIELDS.filter((f) => f.type === "number")) {
      assert(engine.includes(`number("${f.key}", ${f.placeholder}, ${f.min}, ${f.max})`), f.key);
    }
  },
  "every setting is in a displayed group"() {
    for (const f of FIELDS) assert(GROUPS.includes(f.group), f.key);
    for (const group of GROUPS.slice(1)) assert(FIELDS.some((f) => f.group === group), group);
  },
  "round trip without losing anything"() {
    const stored = { remote1: "mega", maxMinutes: 90, hardDelete: true, other: "kept" };
    assert.deepStrictEqual(toSettings(toForm(stored), stored), stored);
  },
  "emptied field: back to the default value"() {
    const stored = { maxMinutes: 90 };
    const next = toSettings({ ...toForm(stored), maxMinutes: " " }, stored);
    assert.deepStrictEqual(next, { hardDelete: false });
  },
  "place of the cloud: only a choice other than the default is saved"() {
    const key = "badgePlace";
    assert.strictEqual(toForm({})[key], "image");
    assert.strictEqual(toForm({ [key]: "inconnu" })[key], "image");
    assert.strictEqual(toSettings({ ...toForm({}), [key]: "icons" }, {})[key], "icons");
    assert(!(key in toSettings(toForm({}), { [key]: "icons" })));
    for (const [id] of field(key).choices) assert.strictEqual(badgePlace(id), id);
    assert.strictEqual(badgePlace(undefined), "image");
  },
  "summary: four values, always shown"() {
    const texts = (stored) => summarize(toForm(stored)).map(([, text]) => text);
    const defaults = ["mega:Stash", "No bandwidth limit", "No time limit", "2 simultaneous uploads"];
    assert.deepStrictEqual(texts({}), defaults);
    assert.deepStrictEqual(texts({ maxMinutes: 0, hardDelete: true, maxRemovals: 5 }), defaults);
    assert.deepStrictEqual(
      texts({ remote1: "box", folder: "/a/b/", maxMinutes: 90, bandwidth: 2.5, transfers: 1 }),
      ["box:a/b", "Up to 2.5 MiB/s", "Stops after 90 min", "1 simultaneous upload"],
    );
  },
  "readable duration"() {
    assert.deepStrictEqual([480, 90, 45, 60, 1440, 0.5].map(formatMinutes), ["8 h", "1 h 30 min", "45 min", "1 h", "24 h", "0.5 min"]);
  },
  "refused values"() {
    for (const [key, value] of [["transfers", "0"], ["transfers", "9"], ["transfers", "2.5"], ["bandwidth", "abc"],
      ["maxPercent", "101"], ["folder", "a/../b"], ["folder", "/"]]) assert(fieldProblem(field(key), value), key + value);
    for (const [key, value] of [["transfers", ""], ["transfers", "8"], ["bandwidth", "2.5"], ["folder", "a/b"],
      ["hardDelete", true]]) assert.strictEqual(fieldProblem(field(key), value), null);
  },
};
for (const [name, run] of Object.entries(tests)) {
  run();
  console.log("ok   ", name);
}
