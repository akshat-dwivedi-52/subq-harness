// Runs before every test file (see bunfig.toml): the tests get a data folder of their own. The app's data folder (`.agent-accel`) holds the person's real chats, and some code under test
// saves there by default (the chat index, the research log), so a test that forgot to pass its own folder once left a file in it.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.SUBQ_HOME) {
  const home = mkdtempSync(join(tmpdir(), "subq-test-home-"));
  process.env.SUBQ_HOME = home;
  // `process.on("exit")` does not run inside Bun's test runner; a global hook from a preload does.
  afterAll(() => rmSync(home, { recursive: true, force: true }));
}
