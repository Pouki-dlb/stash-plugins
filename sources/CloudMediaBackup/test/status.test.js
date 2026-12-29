/** `npm test`: computation of the badges. */
const assert = require("assert");
const { badge, countBlocked, countWaiting, describe, evaluate } = require("./.build/status");

const options = { linked_galleries: false, linked_scenes: false, sidecars: true, all_files: false };
const doc = (rules, extra = {}) => ({
  rules: rules.map((r) => ({ enabled: true, action: "include", ...r })),
  marks: { scene: {}, gallery: {} }, options: { ...options, ...extra },
});
/** Fake Stash: the filter directly contains the answer. */
const find = async (kind, filter, paging, fields) => {
  find.calls.push({ kind, paging, fields });
  if (filter.fail) throw new Error("panne");
  return filter.items.map((i) => (typeof i === "string" ? { id: i } : i));
};
const run = (d) => { find.calls = []; return evaluate(d, find); };
const status = (items, marks = {}) => ({
  version: 3, items: { scene: items, gallery: {} }, rules: { ...doc([]), marks: { scene: marks, gallery: {} } },
});
const selected = (ids, blocked = []) => ({
  scene: new Set(ids), gallery: new Set(), blocked: { scene: new Set(blocked), gallery: new Set() },
});
const state = (counts, ids, mark) =>
  badge("scene", "1", status(counts ? { 1: [...counts, 0].slice(0, 5) } : {}, mark ? { 1: mark } : {}), ids && selected(ids)).state;

const tests = {
  async "rules added up, exclusions taken out, disabled rule ignored"() {
    const r = await run(doc([
      { filters: { scene: { items: ["1", "2"] }, gallery: { items: ["7"] } } },
      { filters: { scene: { items: ["2", "3"] } } },
      { action: "exclude", filters: { scene: { items: ["3"] } } },
      { enabled: false, filters: { scene: { items: ["9"] } } },
    ]));
    assert.deepStrictEqual([[...r.scene], [...r.gallery]], [["1", "2"], ["7"]]);
    assert.deepStrictEqual([[...r.blocked.scene], [...r.blocked.gallery]], [["3"], []]);
    assert(find.calls.every((c) => c.fields === "id" && c.paging.per_page === -1));
  },
  async "linked items, except the excluded ones"() {
    const rules = [
      { filters: { scene: { items: [{ id: "1", galleries: [{ id: "5" }, { id: "6" }] }] } } },
      { action: "exclude", filters: { gallery: { items: ["6"] } } },
    ];
    assert.deepStrictEqual([...(await run(doc(rules, { linked_galleries: true }))).gallery], ["5"]);
    assert.strictEqual((await run(doc(rules))).gallery.size, 0);
  },
  async "an excluded or refused item does not bring along the ones linked to it"() {
    const scene = { filters: { scene: { items: [{ id: "1", files: [{ size: 100 }], galleries: [{ id: "5" }] }] } } };
    const exclude = { action: "exclude", filters: { scene: { items: ["1"] } } };
    const linked = async (rules, mark) => {
      const d = doc(rules, { linked_galleries: true });
      if (mark) d.marks.scene = { 1: mark };
      return (await run(d)).gallery.size;
    };
    assert.deepStrictEqual([await linked([scene]), await linked([scene, exclude]), await linked([scene], "never")], [1, 0, 0]);
    assert.strictEqual(await linked([scene, exclude], "always"), 1);
    assert.deepStrictEqual([await linked([scene, { ...exclude, larger_than: 50 }]), await linked([scene, { ...exclude, larger_than: 500 }])], [0, 1]);
  },
  async "maximum size: primary file only, or every version"() {
    const items = [{ id: "1", files: [{ size: 50 }, { size: 5 }] }, { id: "2", files: [{ size: 10 }] }];
    const rules = [
      { action: "exclude", larger_than: 10, filters: { scene: {}, gallery: {} } },
      { filters: { scene: { items }, gallery: { items: [{ id: "3", files: [] }] } } },
    ];
    const main = await run(doc(rules));
    assert.deepStrictEqual([[...main.scene], [...main.gallery], [...main.blocked.scene]], [["2"], ["3"], ["1"]]);
    // The whole library is not read for an exclusion on size alone.
    assert.deepStrictEqual(find.calls.map((c) => c.fields), ["id files { size }", "id files { size }"]);
    assert.deepStrictEqual([...(await run(doc(rules, { all_files: true }))).scene], ["1", "2"]);
    assert.deepStrictEqual(await countBlocked(rules[0], doc(rules), find), { scene: 1, gallery: 0 });
  },
  async "maximum size limited to some items, and linked items"() {
    const big = [{ size: 50 }];
    const rules = [
      { filters: { gallery: { items: [{ id: "7", scenes: [{ id: "1", files: big }, { id: "2", files: big }] }] } } },
      { action: "exclude", larger_than: 10, filters: { scene: { items: ["1"] } } },
      { action: "exclude", larger_than: 60, filters: { scene: {} } },
    ];
    const r = await run(doc(rules, { linked_scenes: true }));
    assert.deepStrictEqual([[...r.scene], [...r.blocked.scene]], [["2"], ["1"]]);
    assert(find.calls.some((c) => c.fields === "id files { size } scenes { id files { size } }"));
  },
  async "rule on size: larger, smaller, in between, combined exclusion"() {
    const scenes = [5, 10, 15, 20].map((size) => ({ id: String(size), files: [{ size }], galleries: [{ id: "g" + size }] }));
    const pick = async (rules, extra) => {
      const r = await run(doc(rules.map((x) => ({ filters: { scene: x.action ? {} : { items: scenes } }, ...x })), extra));
      return [[...r.scene], [...r.gallery], [...r.blocked.scene]].map((ids) => ids.join());
    };
    assert.deepStrictEqual(await pick([{ larger_than: 10 }]), ["15,20", "", ""]);
    assert.deepStrictEqual(await pick([{ smaller_than: 10 }], { linked_galleries: true }), ["5", "g5", ""]);
    assert.deepStrictEqual(await pick([{ larger_than: 5, smaller_than: 20 }]), ["10,15", "", ""]);
    assert.deepStrictEqual(await pick([{ larger_than: 5 }, { action: "exclude", smaller_than: 15 }]), ["15,20", "", "10"]);
    // Images in a folder: never large files.
    const folder = { filters: { gallery: { items: [{ id: "3", files: [] }] } } };
    assert.strictEqual((await run(doc([{ ...folder, larger_than: 10 }]))).gallery.size, 0);
    assert.strictEqual((await run(doc([{ ...folder, smaller_than: 10 }]))).gallery.size, 1);
  },
  async "a failed request is not taken for an empty selection"() {
    await assert.rejects(run(doc([{ filters: { scene: { fail: true } } }])));
  },
  "states depending on the selection"() {
    assert.strictEqual(state(null, []), "none");
    assert.strictEqual(state(null, ["1"]), "pending");
    assert.strictEqual(state([1, 1, 0, 1], ["1"]), "saved");
    assert.strictEqual(state([12, 40, 0, 12], ["1"]), "partial");
    assert.strictEqual(state([0, 1, 1, 0], ["1"]), "failed");
    assert.strictEqual(state([0, 1, 1, 0], []), "none");
    assert.strictEqual(state([1, 1, 0, 1], []), "removing");
  },
  "files not found on disk"() {
    assert.strictEqual(state([0, 1, 0, 0, 1], ["1"]), "missing");
    assert.strictEqual(state([0, 3, 0, 0, 1], ["1"]), "pending");
    assert.strictEqual(state([1, 3, 0, 1, 1], ["1"]), "partial");
    assert.strictEqual(state([2, 3, 0, 2, 1], ["1"]), "saved");
    assert.strictEqual(state([0, 1, 0, 0, 1], []), "none");
    assert(describe({ state: "saved", saved: 2, wanted: 2, missing: 1 }).includes("except 1"));
  },
  "number waiting, each item counted once"() {
    const items = { 1: [1, 1, 0, 1, 0], 2: [0, 1, 1, 0, 0], 3: [0, 1, 0, 0, 1], 4: [1, 4, 0, 1, 0] };
    const s = status(items, { 5: "always", 6: "never", 7: "always" });
    // 2 failed, 4 partial, 5 and 7 picked by hand; 1 backed up, 3 not found, 6 refused.
    assert.strictEqual(countWaiting(s, selected(["1", "2", "3", "4", "5", "6"])), 4);
    assert.strictEqual(countWaiting(s, undefined), null);
  },
  async "blocked: only if a rule was picking it"() {
    const r = await run(doc([
      { filters: { scene: { items: ["1", "2"] } } },
      { action: "exclude", filters: { scene: { items: ["2", "3"] } } },
    ]));
    const at = (id, counts, mark) =>
      badge("scene", id, status(counts ? { [id]: counts } : {}, mark ? { [id]: mark } : {}), r).state;
    assert.deepStrictEqual([at("1"), at("2"), at("3")], ["pending", "blocked", "none"]);
    assert.strictEqual(at("2", [1, 1, 0, 1, 0]), "removing");
    assert.deepStrictEqual([at("2", null, "always"), at("2", null, "never")], ["pending", "never"]);
    assert.strictEqual(countWaiting(status({}), r), 1);
  },
  async "what an exclusion blocks, even when disabled"() {
    const d = doc([
      { filters: { scene: { items: ["1", "2", "3"] }, gallery: { items: ["7"] } } },
      { action: "exclude", filters: { scene: { items: ["1", "2"] } } },
    ]);
    d.marks.scene = { 3: "always" };
    const exclusion = { action: "exclude", enabled: false, filters: { scene: { items: ["2", "3", "9"] } } };
    assert.deepStrictEqual(await countBlocked(exclusion, d, find), { scene: 1, gallery: 0 });
  },
  "no removal announced without certainty"() {
    assert.strictEqual(state([1, 1, 0, 1], undefined), "saved");
    assert.strictEqual(state([1, 1, 0, 0], []), "saved"); // there before us
  },
  "an individual choice wins"() {
    assert.strictEqual(state(null, [], "always"), "pending");
    assert.strictEqual(state(null, ["1"], "never"), "never");
    assert.strictEqual(state([0, 1, 1, 0], [], "never"), "never");
    assert.strictEqual(state([1, 1, 0, 0], [], "never"), "saved"); // there before us
    assert.strictEqual(state([1, 1, 0, 1], ["1"], "never"), "removing");
    assert.strictEqual(state([1, 1, 0, 1], undefined, "never"), "removing");
  },
};
(async () => {
  let failed = 0;
  for (const [name, test] of Object.entries(tests)) {
    try { await test(); console.log("ok   ", name); } catch (e) { failed++; console.log("ECHEC", name, "\n", e.message); }
  }
  process.exit(failed ? 1 : 0);
})();
