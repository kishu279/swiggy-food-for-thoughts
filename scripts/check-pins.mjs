import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const BAD_RANGE_RE = /[\^~*]|^(latest|next)$/i;
const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
const SHA40_USES_RE = /^[^@\s]+@[0-9a-f]{40}$/;
const EXACT_IMAGE_RE = /^[^:\s]+:(\d+\.\d+[^@\s]*)(@sha256:[0-9a-f]{64})?$/;

function collectPackageJsonPaths(root) {
  const paths = [];
  const rootPkg = join(root, "package.json");
  if (existsSync(rootPkg)) {
    paths.push(rootPkg);
  }
  for (const parent of ["apps", "packages"]) {
    const dir = join(root, parent);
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

function collectWorkflowPaths(root) {
  const dir = join(root, ".github", "workflows");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name))
    .map((e) => join(dir, e.name));
}

function collectComposePaths(root) {
  const candidates = [
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
  ];
  return candidates.map((f) => join(root, f)).filter((p) => existsSync(p));
}

function stripYamlComment(value) {
  const idx = value.indexOf(" #");
  const raw = idx >= 0 ? value.slice(0, idx) : value;
  return raw.trim().replace(/^['"]|['"]$/g, "");
}

export function checkPins(rootDir = process.cwd()) {
  const root = resolve(rootDir);
  const packagePaths = collectPackageJsonPaths(root);
  const workflowPaths = collectWorkflowPaths(root);
  const composePaths = collectComposePaths(root);
  const violations = [];

  for (const pkgPath of packagePaths) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    const relPath = pkgPath.slice(root.length + 1);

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

  for (const wfPath of workflowPaths) {
    const relPath = wfPath.slice(root.length + 1);
    const lines = readFileSync(wfPath, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const usesMatch = line.match(/^\s*(?:-\s*)?uses:\s*(.+)$/);
      if (usesMatch) {
        const usesVal = stripYamlComment(usesMatch[1] ?? "");
        if (usesVal.startsWith("./")) continue;
        if (!SHA40_USES_RE.test(usesVal)) {
          violations.push(`${relPath}:${i + 1} -> uses: "${usesVal}"`);
        }
        continue;
      }
      const imageMatch = line.match(/^\s*(?:-\s*)?image:\s*(.+)$/);
      if (imageMatch) {
        const imageVal = stripYamlComment(imageMatch[1] ?? "");
        if (!EXACT_IMAGE_RE.test(imageVal)) {
          violations.push(`${relPath}:${i + 1} -> image: "${imageVal}"`);
        }
      }
    }
  }

  for (const composePath of composePaths) {
    const relPath = composePath.slice(root.length + 1);
    const lines = readFileSync(composePath, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const match = line.match(/^\s*(?:-\s*)?image:\s*(.+)$/);
      if (!match) continue;
      const imageVal = stripYamlComment(match[1] ?? "");
      if (!EXACT_IMAGE_RE.test(imageVal)) {
        violations.push(`${relPath}:${i + 1} -> image: "${imageVal}"`);
      }
    }
  }

  const workspacePath = join(root, "pnpm-workspace.yaml");
  if (existsSync(workspacePath)) {
    const lines = readFileSync(workspacePath, "utf8").split(/\r?\n/);
    let inOverrides = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      if (/^overrides:\s*$/.test(line)) {
        inOverrides = true;
        continue;
      }
      if (inOverrides && /^\S/.test(line)) {
        inOverrides = false;
      }
      if (!inOverrides) continue;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const kv = trimmed.match(/^(['"]?[^:'"]+['"]?):\s*(.+)$/);
      if (!kv) continue;
      const pkgName = (kv[1] ?? "").replace(/^['"]|['"]$/g, "");
      const spec = stripYamlComment(kv[2] ?? "");
      if (!spec || BAD_RANGE_RE.test(spec)) {
        violations.push(
          `pnpm-workspace.yaml:${i + 1} -> overrides.${pkgName}: "${spec}"`,
        );
      }
    }
  }

  return {
    packagesChecked: packagePaths.length,
    workflowsChecked: workflowPaths.length,
    composeChecked: composePaths.length,
    violations,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = checkPins();
  console.log(
    `check-pins: checked ${result.packagesChecked} package(s), ${result.workflowsChecked} workflow(s), ${result.composeChecked} compose file(s), ${result.violations.length} violation(s).`,
  );
  if (result.violations.length > 0) {
    for (const v of result.violations) {
      console.error(`  FAIL: ${v}`);
    }
    process.exit(1);
  }
}
