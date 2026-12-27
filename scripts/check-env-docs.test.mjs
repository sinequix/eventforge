import assert from "node:assert/strict";
import { undocumentedNames } from "./check-env-docs.mjs";

const files = [
  {
    path: "b.ts",
    text: "process.env.EVENTFORGE_STATE;\nenv.EVENTFORGE_ZED ?? env.VITE_EVENTFORGE_API_URL",
  },
  { path: "c.ts", text: "// EVENTFORGE_STATE_* and EVENTFORGE_TOOL_NAMES\nEVENTFORGE_ZED" },
];

// A longer documented name does not cover its prefix, nor the VITE_ form of another.
assert.deepEqual(undocumentedNames(files, "`EVENTFORGE_STATE_URL` `EVENTFORGE_API_URL`"), [
  ["EVENTFORGE_STATE", "b.ts:1"],
  ["EVENTFORGE_ZED", "b.ts:2"],
  ["VITE_EVENTFORGE_API_URL", "b.ts:2"],
]);
assert.deepEqual(
  undocumentedNames(files, "`EVENTFORGE_STATE=x`, `EVENTFORGE_ZED`, `VITE_EVENTFORGE_API_URL`"),
  [],
);
