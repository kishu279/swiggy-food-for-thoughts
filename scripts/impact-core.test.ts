import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import {
  computeImpactScenarios,
  computeSensitivityTable,
  renderImpactOutput,
  replaceImpactMarkerBlock,
  validateDocs05Markdown,
  validateImpactInputs,
  type ImpactInputs,
} from "./impact-core.js";

const BASE_WORKED_INPUTS: ImpactInputs = {
  N: 8000,
  a: 0.4,
  f0: 0.08,
  f1: 0.03,
  d: 6,
  b: 4,
  h: 5,
  r: 120,
  cf: 150,
  tf: 0.5,
  cs: 40,
  g: 0.5,
  dAOV: 30,
  tr: 0.2,
  dRep: 0,
  AOV: 0,
  opsCost: 0,
  redirectRate: 0,
};

function makeDocsMarkdown(
  jsonObj: Record<string, number>,
  rows: Array<[string, string | number, string, string, string?]>,
): string {
  const tableLines = [
    "| Symbol | Meaning | Value | Tag | Source | n |",
    "|---|---|---|---|---|---|",
    ...rows.map(
      ([sym, val, tag, src, n]) =>
        `| \`${sym}\` | Desc | ${val} | ${tag} | ${src} | ${n ?? ""} |`,
    ),
  ];

  return [
    "# 05 — Impact Model",
    "",
    "## 1. Inputs",
    "",
    ...tableLines,
    "",
    "## 2. Formulas",
    "",
    "<!-- impact:begin -->",
    "",
    "placeholder",
    "",
    "<!-- impact:end -->",
    "",
    "## 5. `scripts/impact.ts` input format",
    "",
    "```json",
    JSON.stringify(jsonObj, null, 2),
    "```",
    "",
  ].join("\n");
}

function makeStandardRows(inputs: ImpactInputs) {
  return [
    ["N", inputs.N, "ASSUMPTION", "est"],
    ["a", inputs.a, "ASSUMPTION", "est"],
    ["f0", inputs.f0, "ASSUMPTION", "est"],
    ["f1", inputs.f1, "ASSUMPTION", "est"],
    ["d", inputs.d, "ASSUMPTION", "est"],
    ["b", inputs.b, "ASSUMPTION", "est"],
    ["h", inputs.h, "ASSUMPTION", "est"],
    ["r", inputs.r, "ASSUMPTION", "est"],
    ["cf", inputs.cf, "ASSUMPTION", "est"],
    ["tf", inputs.tf, "ASSUMPTION", "est"],
    ["cs", inputs.cs, "ASSUMPTION", "est"],
    ["g", inputs.g, "ASSUMPTION", "est"],
    ["ΔAOV", inputs.dAOV, "ASSUMPTION", "est"],
    ["tr", inputs.tr, "ASSUMPTION", "est"],
    ["Δrep", inputs.dRep, "ASSUMPTION", "est"],
    ["AOV", inputs.AOV, "ASSUMPTION", "est"],
    ["Ops_₹", inputs.opsCost, "ASSUMPTION", "est"],
    ["redirectRate", inputs.redirectRate, "ASSUMPTION", "est"],
  ] as Array<[string, string | number, string, string, string?]>;
}

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Impact Model Core & Validator", () => {
  it("T-IM-01 reproduces docs/05 §3 worked example and rejects invalid edge cases", () => {
    const scenarios = computeImpactScenarios(BASE_WORKED_INPUTS);
    assert.equal(scenarios.base.H, 3200);
    assert.equal(scenarios.base.F_avoided, 160);
    assert.equal(scenarios.base.riderHoursSavedNet, 253.3);
    assert.equal(scenarios.base.Rider_Rs, 30400);
    assert.equal(scenarios.base.Failure_Rs, 24000);
    assert.equal(scenarios.base.Support_Rs, 3200);
    assert.equal(scenarios.base.Group_Rs, 9600);
    assert.equal(scenarios.base.Gross_Rs, 67200);
    assert.equal(scenarios.base.netLabel, "ops cost not modelled");

    // Redirect term subtracts R * h / 60 hours from Rider_saved
    const withRedirect = computeImpactScenarios({
      ...BASE_WORKED_INPUTS,
      redirectRate: 0.1,
    });
    assert.equal(withRedirect.base.R, 320);
    assert.equal(withRedirect.base.redirectHours, 26.7);
    assert.equal(withRedirect.base.riderHoursSavedNet, 226.7);

    // High caps a at 1 when base a * 1.25 > 1
    const highCap = computeImpactScenarios({
      ...BASE_WORKED_INPUTS,
      a: 0.9,
    });
    assert.equal(highCap.high.a, 1);

    // Validation failures
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, b: 0 }),
      /b must be > 0/,
    );
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, a: 0 }),
      /a must be in \(0, 1\]/,
    );
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, f0: -0.01 }),
      /f0 must be in \[0, 1\]/,
    );
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, f0: 1.01 }),
      /f0 must be in \[0, 1\]/,
    );
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, f1: -0.01 }),
      /f1 must be in \[0, 1\]/,
    );
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, f1: 1.01 }),
      /f1 must be in \[0, 1\]/,
    );

    // Non-positive savings (f1 >= f0): allowed, emits warning and negative signs
    const worseInputs: ImpactInputs = { ...BASE_WORKED_INPUTS, f1: 0.095 };
    const validatedWorse = validateImpactInputs(worseInputs);
    const worseScenarios = computeImpactScenarios(validatedWorse);
    assert.equal(worseScenarios.base.fDiff, -0.015);
    assert.equal(worseScenarios.base.F_avoided, -48);
    assert.equal(worseScenarios.base.Failure_Rs, -7200);
    assert.equal(worseScenarios.base.Support_Rs, -960);
    assert.equal(worseScenarios.low.fDiff, -0.0075);
    assert.equal(worseScenarios.high.fDiff, -0.0225);
    const worseRendered = renderImpactOutput(validatedWorse);
    assert.ok(
      worseRendered.includes("FAILURE RATE INCREASES UNDER THESE INPUTS"),
    );
    assert.ok(worseRendered.includes("-₹7,200"));

    const equalInputs: ImpactInputs = { ...BASE_WORKED_INPUTS, f1: 0.08 };
    const equalRendered = renderImpactOutput(validateImpactInputs(equalInputs));
    assert.ok(
      equalRendered.includes("FAILURE RATE INCREASES UNDER THESE INPUTS"),
    );

    assert.throws(() => validateImpactInputs({}), /cannot be empty/);
    assert.throws(
      () => validateImpactInputs({ ...BASE_WORKED_INPUTS, extraKey: 1 }),
      /Unknown impact input symbol/,
    );

    // Table vs JSON mismatch
    const rowsMismatch = makeStandardRows(BASE_WORKED_INPUTS);
    rowsMismatch[0]![1] = 9000;
    assert.throws(
      () =>
        validateDocs05Markdown(
          makeDocsMarkdown(
            BASE_WORKED_INPUTS as unknown as Record<string, number>,
            rowsMismatch,
          ),
        ),
      /Table\/JSON mismatch/,
    );

    // Missing/invalid tag
    const rowsBadTag = makeStandardRows(BASE_WORKED_INPUTS);
    rowsBadTag[0]![2] = "";
    assert.throws(
      () =>
        validateDocs05Markdown(
          makeDocsMarkdown(
            BASE_WORKED_INPUTS as unknown as Record<string, number>,
            rowsBadTag,
          ),
        ),
      /invalid or missing tag/,
    );

    // MEASURED without source
    const rowsMeasuredNoSrc = makeStandardRows(BASE_WORKED_INPUTS);
    rowsMeasuredNoSrc[0]![2] = "MEASURED";
    rowsMeasuredNoSrc[0]![3] = "";
    rowsMeasuredNoSrc[0]![4] = "50";
    assert.throws(
      () =>
        validateDocs05Markdown(
          makeDocsMarkdown(
            BASE_WORKED_INPUTS as unknown as Record<string, number>,
            rowsMeasuredNoSrc,
          ),
        ),
      /non-empty Source/,
    );
  });

  it("T-IM-02 impact --write and --check pass on matching doc and fail after editing any input", () => {
    const dir = mkdtempSync(join(tmpdir(), "impact-cli-test-"));
    tempDirs.push(dir);
    const mdPath = join(dir, "docs05.md");

    const rawDoc = makeDocsMarkdown(
      BASE_WORKED_INPUTS as unknown as Record<string, number>,
      makeStandardRows(BASE_WORKED_INPUTS),
    );
    const writtenDoc = replaceImpactMarkerBlock(
      rawDoc,
      renderImpactOutput(BASE_WORKED_INPUTS),
    );
    writeFileSync(mdPath, writtenDoc, "utf8");

    const cliScript = resolve(import.meta.dirname, "impact.ts");
    execFileSync(
      process.execPath,
      ["--import", "tsx", cliScript, "--check", "--file", mdPath],
      { encoding: "utf8" },
    );

    // Edit one input value in JSON without updating markers or table -> must fail
    const mutated = readFileSync(mdPath, "utf8").replace(
      '"N": 8000',
      '"N": 9000',
    );
    writeFileSync(mdPath, mutated, "utf8");
    assert.throws(() => {
      execFileSync(
        process.execPath,
        ["--import", "tsx", cliScript, "--check", "--file", mdPath],
        { encoding: "utf8", stdio: "pipe" },
      );
    });
  });

  it("T-IM-03 sensitivity table is sorted descending by swing and applies exact §4 multipliers", () => {
    const scenarios = computeImpactScenarios(BASE_WORKED_INPUTS);
    assert.equal(scenarios.low.a, 0.2);
    assert.equal(scenarios.low.fDiff, 0.025);
    assert.equal(scenarios.low.b, 3);
    assert.equal(scenarios.low.dAOV, 15);
    assert.equal(scenarios.high.a, 0.5);
    assert.equal(scenarios.high.fDiff, 0.075);
    assert.equal(scenarios.high.b, 5);
    assert.equal(scenarios.high.dAOV, 45);

    const sens = computeSensitivityTable(BASE_WORKED_INPUTS);
    assert.equal(sens.rows.length, 4);
    for (let i = 1; i < sens.rows.length; i++) {
      assert.ok(sens.rows[i - 1]!.swingGrossRs >= sens.rows[i]!.swingGrossRs);
    }
    assert.deepEqual(sens.topTwo, [sens.rows[0]!.symbol, sens.rows[1]!.symbol]);
  });
});
