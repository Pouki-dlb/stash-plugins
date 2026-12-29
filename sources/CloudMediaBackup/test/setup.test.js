const assert = require("assert");
const { currentStep, pythonMissing, rcloneCommand } = require("./.build/setup.js");

const setup = (more) => ({ rclone: "1.76", rclone_ok: true, remote: "mega", remote_type: "mega", mega_remotes: [], ...more });
const tests = {
  "steps of the guide"() {
    assert.strictEqual(currentStep(setup({ rclone: null, rclone_ok: false, remote_type: null }), false), "rclone");
    assert.strictEqual(currentStep(setup({ rclone: "1.53", rclone_ok: false }), false), "rclone");
    assert.strictEqual(currentStep(setup({ remote_type: null }), false), "mega");
    assert.strictEqual(currentStep(setup({ remote_type: "drive" }), false), "mega");
    assert.strictEqual(currentStep(setup(), false), "test");
    assert.strictEqual(currentStep(null, false), "rule");
    assert.strictEqual(currentStep(null, true), null);
  },
  "missing Python, depending on the system"() {
    for (const [message, os] of [
      ["exit status 9009", "windows"],
      ["exit status 9009", ""],
      ['error running plugin: exec: "python3": executable file not found in %PATH%', "windows"],
      ['error running plugin: exec: "python3": executable file not found in $PATH', "linux"],
      ["Python 3.9 or later is required, Stash uses 3.7", "linux"],
      ["exit status 1", "darwin"],
    ]) assert(pythonMissing(message, os), message);
    for (const [message, os] of [["exit status 1", "linux"], ["exit status 1", "windows"],
      ["setting 02folder: invalid folder", "darwin"], ["rules.json is unreadable: x", "linux"]]) {
      assert(!pythonMissing(message, os), message);
    }
  },
  "rclone command"() {
    assert.strictEqual(rcloneCommand("config", "linux", false, "", ""), "rclone config");
    assert.strictEqual(rcloneCommand("config", "linux", false, "/opt/my tools/rclone", "/a/b.conf"),
      '"/opt/my tools/rclone" config --config /a/b.conf');
    assert.strictEqual(rcloneCommand("config", "windows", false, "C:\\Program Files\\rclone.exe", ""),
      '& "C:\\Program Files\\rclone.exe" config');
    assert.strictEqual(rcloneCommand("about mega:", "linux", true, "/root/.stash/rclone", "/root/.stash/rclone.conf"),
      "docker exec -it stash /root/.stash/rclone about mega: --config /root/.stash/rclone.conf");
  },
};
for (const [name, run] of Object.entries(tests)) {
  run();
  console.log("ok   ", name);
}
