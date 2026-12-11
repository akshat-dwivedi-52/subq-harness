import { expect, test } from "bun:test";
import path from "node:path";
import { HOME_DIR } from "./subq";

// The app's own data folder holds real chats. If this fails, the test preload (bunfig.toml, src/test-setup.ts) is not running, and a test can write into that folder.
test("tests never use the app's real data folder", () => {
  expect(HOME_DIR).not.toBe(path.join(process.cwd(), ".agent-accel"));
  expect(HOME_DIR.startsWith(path.join(process.cwd(), ".agent-accel"))).toBe(
    false,
  );
});
