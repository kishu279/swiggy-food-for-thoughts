import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPins } from "./check-pins.mjs";

const tempDirs = [];

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "check-pins-test-"));
  tempDirs.push(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "tmp",
      private: true,
      devDependencies: { typescript: "6.0.3" },
    }),
  );
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("checkPins", () => {
  it("fails when a workflow uses: is not a 40-hex SHA", () => {
    const dir = makeTempRepo();
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github", "workflows", "ci.yml"),
      "jobs:\n  build:\n    steps:\n      - uses: actions/checkout@v7.0.1\n",
    );

    const res = checkPins(dir);
    expect(res.violations).toHaveLength(1);
    expect(res.violations[0]).toContain("actions/checkout@v7.0.1");
  });

  it("passes when a workflow uses: is a 40-hex SHA with tag comment", () => {
    const dir = makeTempRepo();
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github", "workflows", "ci.yml"),
      "jobs:\n  build:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
    );

    const res = checkPins(dir);
    expect(res.violations).toHaveLength(0);
  });

  it("fails when docker-compose image is latest, major-only, or untagged", () => {
    const dir = makeTempRepo();
    writeFileSync(
      join(dir, "docker-compose.yml"),
      [
        "services:",
        "  a:",
        "    image: postgres:latest",
        "  b:",
        "    image: postgres:16",
        "  c:",
        "    image: redis",
        "  d:",
        "    image: postgres:16-alpine",
      ].join("\n"),
    );

    const res = checkPins(dir);
    expect(res.violations).toHaveLength(4);
  });

  it("passes when docker-compose image has an exact version tag", () => {
    const dir = makeTempRepo();
    writeFileSync(
      join(dir, "docker-compose.yml"),
      "services:\n  db:\n    image: postgres:16.6-alpine\n  cache:\n    image: redis:7.4.2-alpine\n",
    );

    const res = checkPins(dir);
    expect(res.violations).toHaveLength(0);
  });

  it("fails when a workflow services image is latest, major-only, or untagged", () => {
    const dir = makeTempRepo();
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github", "workflows", "ci.yml"),
      "jobs:\n  build:\n    services:\n      pg:\n        image: postgres:17\n",
    );

    const res = checkPins(dir);
    expect(res.violations).toHaveLength(1);
    expect(res.violations[0]).toContain("postgres:17");
  });

  it("fails when a workflow redis service image has no exact version", () => {
    const dir = makeTempRepo();
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(dir, ".github", "workflows", "ci.yml"),
      "jobs:\n  build:\n    services:\n      redis:\n        image: redis:7-alpine\n",
    );

    const res = checkPins(dir);
    expect(res.violations).toHaveLength(1);
    expect(res.violations[0]).toContain("redis:7-alpine");
  });

  it("accepts exact pins and rejects ranges in pnpm.overrides", () => {
    const validDir = makeTempRepo();
    writeFileSync(
      join(validDir, "package.json"),
      JSON.stringify({
        name: "tmp",
        private: true,
        pnpm: { overrides: { effect: "3.22.5", ws: "8.23.0" } },
      }),
    );
    expect(checkPins(validDir).violations).toHaveLength(0);

    const invalidDir = makeTempRepo();
    writeFileSync(
      join(invalidDir, "package.json"),
      JSON.stringify({
        name: "tmp",
        private: true,
        pnpm: { overrides: { effect: "^3.22.5", ws: "~8.23.0" } },
      }),
    );
    const badRes = checkPins(invalidDir);
    expect(badRes.violations).toHaveLength(2);
    expect(badRes.violations[0]).toContain("pnpm.overrides.effect");
    expect(badRes.violations[1]).toContain("pnpm.overrides.ws");

    const wsValidDir = makeTempRepo();
    writeFileSync(
      join(wsValidDir, "pnpm-workspace.yaml"),
      "packages:\n  - 'apps/*'\noverrides:\n  effect: 3.22.5\n  ws: '8.23.0'\n",
    );
    expect(checkPins(wsValidDir).violations).toHaveLength(0);

    const wsInvalidDir = makeTempRepo();
    writeFileSync(
      join(wsInvalidDir, "pnpm-workspace.yaml"),
      "packages:\n  - 'apps/*'\noverrides:\n  effect: ^3.22.5\n  ws: ~8.23.0\n",
    );
    const wsBadRes = checkPins(wsInvalidDir);
    expect(wsBadRes.violations).toHaveLength(2);
    expect(wsBadRes.violations[0]).toContain("overrides.effect");
    expect(wsBadRes.violations[1]).toContain("overrides.ws");
  });
});
