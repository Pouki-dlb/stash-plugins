/** `npm test`: tracking of the current sync. */
const assert = require("assert");
const { describeLive, describeUpload, roughly } = require("./.build/live");

const G = 1024 ** 3;
const live = {
  sent: 412 * G, left: 88 * G, files: 312, total_files: 3400, speed: 50 * 1024 ** 2, seconds_left: 1800,
  stops_in: null, ending: false,
};
const time = (change) => describeLive({ ...live, ...change }).time;
const tests = {
  "amounts and speed"() {
    assert.strictEqual(describeLive(live).amounts, "412 GiB of 500 GiB · 312 of 3,400 files · 50.0 MiB/s");
    assert.strictEqual(describeLive({ ...live, speed: null, total_files: 1, files: 0 }).amounts, "412 GiB of 500 GiB · 0 of 1 file");
  },
  "a file in progress"() {
    const upload = { path: "Videos/Studio/film.mp4", sent: 1.5 * G, size: 2 * G, speed: 3 * 1024 ** 2 };
    assert.deepStrictEqual(describeUpload(upload), { name: "film.mp4", percent: 75, amounts: "75% of 2 GiB · 3.0 MiB/s" });
    assert.strictEqual(describeUpload({ ...upload, speed: null }).amounts, "75% of 2 GiB");
    assert.strictEqual(describeUpload({ ...upload, path: "a", sent: 0, size: 0 }).percent, 100);
  },
  "time remaining"() {
    assert.strictEqual(time({}), "Time left: about 30 min.");
    assert.strictEqual(time({ stops_in: 7200 }), "Time left: about 30 min.");
    assert.strictEqual(time({ seconds_left: 86000, stops_in: 20400 }), "This sync stops in 5 h 40 min. Total time left: about 24 h.");
    assert.strictEqual(time({ seconds_left: null, speed: null }), "Estimating the time left...");
    assert.strictEqual(time({ seconds_left: null, speed: 0 }), "Nothing was sent in the last minute.");
    assert.strictEqual(time({ ending: true, stops_in: 0 }), "Finishing the files being sent, then the sync stops.");
  },
  "rounded durations"() {
    assert.deepStrictEqual([20, 90, 3599, 5000, 80000].map(roughly),
      ["less than a minute", "about 2 min", "about 1 h", "about 1 h 20 min", "about 22 h"]);
  },
};
for (const [name, run] of Object.entries(tests)) {
  run();
  console.log("ok   ", name);
}
