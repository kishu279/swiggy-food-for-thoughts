import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(process.cwd());
const BAD_RANGE_RE = /[\^~*]|^(latest|next)$/i;
const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

function collectPackageJsonPaths() {
  const paths = [join(ROOT, "package.json")];
  for (const parent of ["apps", "packages"]) {
    const dir = join(ROOT, parent);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(dir, entry.name, "package.json");
      if (existsSync(pkgPath)) {
        paths.push(pkgPath);
      }
    }
  }
  return paths;
}

const packagePaths = collectPackageJsonPaths();
const violations = [];

for (const pkgPath of packagePaths) {
  const raw = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(raw);
  const relPath = pkgPath.slice(ROOT.length + 1);

  for (const field of DEP_FIELDS) {
    const deps = pkg[field];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== "string" || BAD_RANGE_RE.test(spec.trim())) {
        violations.push(`${relPath} -> ${field}.${name}: "${spec}"`);
      }
    }
  }

  const overrides = pkg.pnpm?.overrides;
  if (overrides && typeof overrides === "object") {
    for (const [name, spec] of Object.entries(overrides)) {
      if (typeof spec !== "string" || BAD_RANGE_RE.test(spec.trim())) {
        violations.push(`${relPath} -> pnpm.overrides.${name}: "${spec}"`);
      }
    }
  }
}

console.log(
  `check-pins: checked ${packagePaths.length} package(s), ${violations.length} violation(s).`,
);

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`  FAIL: ${v}`);
  }
  process.exit(1);
}
