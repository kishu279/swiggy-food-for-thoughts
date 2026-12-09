import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { getExpectedScreenFiles } from "./screens-expected.mjs";

const screensDir = resolve(process.cwd(), "docs/progress/screens");
const expected = getExpectedScreenFiles();

const missing = [];
const empty = [];

for (const file of expected) {
  const fullPath = resolve(screensDir, file);
  if (!existsSync(fullPath)) {
    missing.push(file);
  } else if (statSync(fullPath).size === 0) {
    empty.push(file);
  }
}

if (missing.length > 0 || empty.length > 0) {
  console.error("Screen manifest verification FAILED:");
  if (missing.length > 0) {
    console.error(`  Missing (${missing.length}):`, missing.join(", "));
  }
  if (empty.length > 0) {
    console.error(`  Empty (${empty.length}):`, empty.join(", "));
  }
  process.exit(1);
}

console.log(
  `Verified ${expected.length}/${expected.length} non-empty screenshots in ${screensDir}`,
);
