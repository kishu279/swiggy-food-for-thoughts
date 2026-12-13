export const REQUIRED_IMPACT_KEYS = [
  "N",
  "a",
  "f0",
  "f1",
  "d",
  "b",
  "h",
  "r",
  "cf",
  "tf",
  "cs",
  "g",
  "dAOV",
  "tr",
  "dRep",
  "AOV",
  "opsCost",
] as const;

export const ALLOWED_IMPACT_KEYS = [
  ...REQUIRED_IMPACT_KEYS,
  "redirectRate",
] as const;

export type EvidenceTag = "ASSUMPTION" | "MEASURED" | "BENCHMARK" | "SIMULATED";

export const VALID_EVIDENCE_TAGS: ReadonlySet<string> = new Set<EvidenceTag>([
  "ASSUMPTION",
  "MEASURED",
  "BENCHMARK",
  "SIMULATED",
]);

export interface ImpactInputs {
  N: number;
  a: number;
  f0: number;
  f1: number;
  d: number;
  b: number;
  h: number;
  r: number;
  cf: number;
  tf: number;
  cs: number;
  g: number;
  dAOV: number;
  tr: number;
  dRep: number;
  AOV: number;
  opsCost: number;
  redirectRate: number;
}

export interface ImpactScenarioResult {
  name: "Low" | "Base" | "High";
  a: number;
  f0: number;
  f1: number;
  fDiff: number;
  b: number;
  dAOV: number;
  H: number;
  F_avoided: number;
  R: number;
  redirectHours: number;
  riderHoursSavedNet: number;
  Rider_Rs: number;
  Failure_Rs: number;
  Support_Rs: number;
  Group_Rs: number;
  Repeat_Rs: number;
  Gross_Rs: number;
  Net_Rs: number;
  netLabel: string;
}

export interface SensitivityRow {
  symbol: "a" | "f0" | "b" | "dAOV";
  baseValue: number;
  lowValue: number;
  highValue: number;
  lowGrossRs: number;
  highGrossRs: number;
  swingGrossRs: number;
}

export interface ParsedDocs05TableRow {
  rawSymbol: string;
  jsonKey: string;
  value: number;
  tag: string;
  source: string;
  n: number | null;
}

export interface ValidatedDocs05 {
  inputs: ImpactInputs;
  rows: ParsedDocs05TableRow[];
}

export const IMPACT_BEGIN_MARKER = "<!-- impact:begin -->";
export const IMPACT_END_MARKER = "<!-- impact:end -->";

const SYMBOL_TO_JSON: Record<string, string> = {
  ΔAOV: "dAOV",
  Δrep: "dRep",
  "Ops_₹": "opsCost",
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export function validateImpactInputs(raw: unknown): ImpactInputs {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Impact JSON must be a non-null object");
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) {
    throw new Error("Impact JSON cannot be empty");
  }

  const allowedSet = new Set<string>(ALLOWED_IMPACT_KEYS);
  const unknownKeys = keys.filter((k) => !allowedSet.has(k));
  if (unknownKeys.length > 0) {
    throw new Error(
      `Unknown impact input symbol(s) in JSON: ${unknownKeys.join(", ")}`,
    );
  }

  const missingKeys = REQUIRED_IMPACT_KEYS.filter((k) => !(k in obj));
  if (missingKeys.length > 0) {
    throw new Error(
      `Missing required impact input symbol(s) in JSON: ${missingKeys.join(", ")}`,
    );
  }

  for (const key of keys) {
    const val = obj[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new Error(`Impact input "${key}" must be a finite number`);
    }
  }

  const parsed: ImpactInputs = {
    N: obj.N as number,
    a: obj.a as number,
    f0: obj.f0 as number,
    f1: obj.f1 as number,
    d: obj.d as number,
    b: obj.b as number,
    h: obj.h as number,
    r: obj.r as number,
    cf: obj.cf as number,
    tf: obj.tf as number,
    cs: obj.cs as number,
    g: obj.g as number,
    dAOV: obj.dAOV as number,
    tr: obj.tr as number,
    dRep: obj.dRep as number,
    AOV: obj.AOV as number,
    opsCost: obj.opsCost as number,
    redirectRate: typeof obj.redirectRate === "number" ? obj.redirectRate : 0,
  };

  if (parsed.N <= 0) throw new Error("N must be > 0");
  if (parsed.a <= 0 || parsed.a > 1) {
    throw new Error("a must be in (0, 1]");
  }
  if (parsed.b <= 0) throw new Error("b must be > 0");
  if (parsed.f0 < 0 || parsed.f0 > 1) {
    throw new Error("f0 must be in [0, 1]");
  }
  if (parsed.f1 < 0 || parsed.f1 > 1) {
    throw new Error("f1 must be in [0, 1]");
  }
  if (parsed.g < 0 || parsed.g > 1) {
    throw new Error("g must be in [0, 1]");
  }
  if (parsed.redirectRate < 0 || parsed.redirectRate > 1) {
    throw new Error("redirectRate must be in [0, 1]");
  }
  for (const key of [
    "d",
    "h",
    "r",
    "cf",
    "tf",
    "cs",
    "dAOV",
    "tr",
    "dRep",
    "AOV",
    "opsCost",
  ] as const) {
    if (parsed[key] < 0) {
      throw new Error(`${key} must be >= 0`);
    }
  }

  return parsed;
}

function evaluateScenarioMath(
  name: "Low" | "Base" | "High",
  inputs: ImpactInputs,
): ImpactScenarioResult {
  const H = inputs.N * inputs.a;
  const fDiff = inputs.f0 - inputs.f1;
  const F_avoided = H * fDiff;
  const R = H * inputs.redirectRate;
  const redirectHoursRaw = (R * inputs.h) / 60;
  const riderSavedRaw =
    (H * inputs.d - Math.ceil(H / inputs.b) * inputs.h) / 60;
  const riderSavedNetRaw = riderSavedRaw - redirectHoursRaw;

  const Rider_Rs = Math.round(riderSavedNetRaw * inputs.r);
  const Failure_Rs = Math.round(F_avoided * inputs.cf);
  const Support_Rs = Math.round(F_avoided * inputs.tf * inputs.cs);
  const Group_Rs = Math.round(H * inputs.g * inputs.dAOV * inputs.tr);
  const Repeat_Rs = Math.round(H * inputs.dRep * inputs.AOV * inputs.tr);
  const Gross_Rs = Rider_Rs + Failure_Rs + Support_Rs + Group_Rs + Repeat_Rs;
  const opsRounded = Math.round(inputs.opsCost);
  const Net_Rs = Gross_Rs - opsRounded;

  return {
    name,
    a: round4(inputs.a),
    f0: round4(inputs.f0),
    f1: round4(inputs.f1),
    fDiff: round4(fDiff),
    b: round4(inputs.b),
    dAOV: round4(inputs.dAOV),
    H: Math.round(H),
    F_avoided: Math.round(F_avoided * 10) / 10,
    R: Math.round(R * 10) / 10,
    redirectHours: round1(redirectHoursRaw),
    riderHoursSavedNet: round1(riderSavedNetRaw),
    Rider_Rs,
    Failure_Rs,
    Support_Rs,
    Group_Rs,
    Repeat_Rs,
    Gross_Rs,
    Net_Rs,
    netLabel:
      inputs.opsCost === 0
        ? "ops cost not modelled"
        : `₹${Net_Rs.toLocaleString("en-IN")}`,
  };
}

export function computeImpactScenarios(base: ImpactInputs): {
  low: ImpactScenarioResult;
  base: ImpactScenarioResult;
  high: ImpactScenarioResult;
} {
  const fDiffBase = base.f0 - base.f1;

  const lowInputs: ImpactInputs = {
    ...base,
    a: base.a * 0.5,
    f1: Math.max(0, Math.min(1, base.f0 - fDiffBase * 0.5)),
    b: base.b * 0.75,
    dAOV: base.dAOV * 0.5,
  };

  const highInputs: ImpactInputs = {
    ...base,
    a: Math.min(base.a * 1.25, 1),
    f1: Math.max(0, Math.min(1, base.f0 - fDiffBase * 1.5)),
    b: base.b * 1.25,
    dAOV: base.dAOV * 1.5,
  };

  return {
    low: evaluateScenarioMath("Low", lowInputs),
    base: evaluateScenarioMath("Base", base),
    high: evaluateScenarioMath("High", highInputs),
  };
}

export function computeSensitivityTable(base: ImpactInputs): {
  rows: SensitivityRow[];
  topTwo: ["a" | "f0" | "b" | "dAOV", "a" | "f0" | "b" | "dAOV"];
} {
  const params: Array<"a" | "f0" | "b" | "dAOV"> = ["a", "f0", "b", "dAOV"];
  const rows: SensitivityRow[] = [];

  for (const symbol of params) {
    const baseVal = base[symbol];
    const lowVal = baseVal * 0.5;
    const highVal =
      symbol === "a" || symbol === "f0"
        ? Math.min(1, baseVal * 1.5)
        : baseVal * 1.5;

    const lowOut = evaluateScenarioMath("Base", { ...base, [symbol]: lowVal });
    const highOut = evaluateScenarioMath("Base", {
      ...base,
      [symbol]: highVal,
    });

    rows.push({
      symbol,
      baseValue: baseVal,
      lowValue: lowVal,
      highValue: highVal,
      lowGrossRs: lowOut.Gross_Rs,
      highGrossRs: highOut.Gross_Rs,
      swingGrossRs: Math.abs(highOut.Gross_Rs - lowOut.Gross_Rs),
    });
  }

  rows.sort((x, y) => {
    if (y.swingGrossRs !== x.swingGrossRs) {
      return y.swingGrossRs - x.swingGrossRs;
    }
    return params.indexOf(x.symbol) - params.indexOf(y.symbol);
  });

  return {
    rows,
    topTwo: [rows[0]!.symbol, rows[1]!.symbol],
  };
}

export function parseDocs05FencedJson(markdown: string): unknown {
  const match = markdown.match(/## 5\.[\s\S]*?```json\s*([\s\S]*?)```/);
  if (!match?.[1]) {
    throw new Error("Could not find fenced ```json``` block in docs/05 §5");
  }
  return JSON.parse(match[1]) as unknown;
}

export function parseDocs05InputsTable(
  markdown: string,
): ParsedDocs05TableRow[] {
  const sectionMatch = markdown.match(/## 1\. Inputs([\s\S]*?)## 2\./);
  if (!sectionMatch?.[1]) {
    throw new Error("Could not find '## 1. Inputs' section in docs/05");
  }
  const lines = sectionMatch[1]
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("|"));

  if (lines.length < 3) {
    throw new Error("Inputs table in docs/05 §1 is missing rows");
  }

  const headerCells = lines[0]!
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim().toLowerCase());
  const symIdx = headerCells.indexOf("symbol");
  const tagIdx = headerCells.indexOf("tag");
  const sourceIdx = headerCells.indexOf("source");
  const nIdx = headerCells.indexOf("n");
  const valIdx = headerCells.findIndex(
    (h) => h === "value" || h === "example value" || h === "input value",
  );
  if (symIdx === -1 || valIdx === -1 || tagIdx === -1 || sourceIdx === -1) {
    throw new Error(
      "Inputs table header in docs/05 §1 must contain Symbol, Value/Example value, Tag, and Source columns",
    );
  }

  const parsedRows: ParsedDocs05TableRow[] = [];
  for (const line of lines.slice(2)) {
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length <= Math.max(symIdx, valIdx, tagIdx, sourceIdx)) {
      continue;
    }

    const rawSymbol = (cells[symIdx] ?? "").replace(/`/g, "").trim();
    if (!rawSymbol) continue;
    const jsonKey = SYMBOL_TO_JSON[rawSymbol] ?? rawSymbol;

    const rawVal = (cells[valIdx] ?? "").replace(/,/g, "").trim();
    const numVal = Number(rawVal);
    if (rawVal === "" || !Number.isFinite(numVal)) {
      throw new Error(
        `Invalid numeric value "${cells[valIdx] ?? ""}" for symbol "${rawSymbol}" in docs/05 §1`,
      );
    }

    const tag = (cells[tagIdx] ?? "").trim();
    if (!VALID_EVIDENCE_TAGS.has(tag)) {
      throw new Error(
        `Row "${rawSymbol}" has invalid or missing tag "${tag}". Allowed: ASSUMPTION, MEASURED, BENCHMARK, SIMULATED`,
      );
    }

    const source = (cells[sourceIdx] ?? "").trim();
    let nVal: number | null = null;
    if (nIdx !== -1 && (cells[nIdx] ?? "").trim() !== "") {
      const parsedN = Number((cells[nIdx] ?? "").trim());
      if (Number.isInteger(parsedN) && parsedN > 0) {
        nVal = parsedN;
      }
    } else {
      const inlineMatch = source.match(/\bn\s*=\s*(\d+)\b/i);
      if (inlineMatch?.[1]) {
        nVal = Number(inlineMatch[1]);
      }
    }

    if (tag === "MEASURED" || tag === "BENCHMARK") {
      if (source.length === 0) {
        throw new Error(
          `Row "${rawSymbol}" tagged ${tag} must have a non-empty Source`,
        );
      }
      if (nVal === null || nVal <= 0) {
        throw new Error(
          `Row "${rawSymbol}" tagged ${tag} must declare sample size n`,
        );
      }
    }

    parsedRows.push({
      rawSymbol,
      jsonKey,
      value: numVal,
      tag,
      source,
      n: nVal,
    });
  }

  return parsedRows;
}

export function validateDocs05Markdown(markdown: string): ValidatedDocs05 {
  const rawJson = parseDocs05FencedJson(markdown);
  const inputs = validateImpactInputs(rawJson);
  const rows = parseDocs05InputsTable(markdown);

  const rowMap = new Map<string, ParsedDocs05TableRow>();
  for (const row of rows) {
    if (rowMap.has(row.jsonKey)) {
      throw new Error(`Duplicate symbol "${row.jsonKey}" in docs/05 §1 table`);
    }
    rowMap.set(row.jsonKey, row);
  }

  for (const [jsonKey, jsonVal] of Object.entries(inputs)) {
    const row = rowMap.get(jsonKey);
    if (!row) {
      throw new Error(
        `JSON symbol "${jsonKey}" is missing from docs/05 §1 table`,
      );
    }
    if (Math.abs(row.value - jsonVal) > 1e-9) {
      throw new Error(
        `Table/JSON mismatch for "${jsonKey}": table=${row.value}, json=${jsonVal}`,
      );
    }
  }

  return { inputs, rows };
}

function fmtRs(val: number): string {
  if (val < 0) {
    return `-₹${Math.abs(val).toLocaleString("en-IN")}`;
  }
  return `₹${val.toLocaleString("en-IN")}`;
}

export function renderImpactOutput(inputs: ImpactInputs): string {
  const { low, base, high } = computeImpactScenarios(inputs);
  const sensitivity = computeSensitivityTable(inputs);

  const lines: string[] = [];
  if (inputs.f1 >= inputs.f0) {
    lines.push("FAILURE RATE INCREASES UNDER THESE INPUTS");
    lines.push("");
  }

  lines.push(
    "| Scenario | `a` | `f0 - f1` | `b` | `ΔAOV` | H | F_avoided | Rider h saved (net) | Rider ₹ | Failure ₹ | Support ₹ | Group ₹ | Repeat ₹ | Gross ₹/month | Net ₹/month |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  );

  for (const sc of [low, base, high]) {
    lines.push(
      `| ${sc.name} | ${sc.a} | ${sc.fDiff} | ${sc.b} | ${sc.dAOV} | ${sc.H} | ${sc.F_avoided} | ${sc.riderHoursSavedNet.toFixed(1)} | ${fmtRs(sc.Rider_Rs)} | ${fmtRs(sc.Failure_Rs)} | ${fmtRs(sc.Support_Rs)} | ${fmtRs(sc.Group_Rs)} | ${fmtRs(sc.Repeat_Rs)} | ${fmtRs(sc.Gross_Rs)} | ${sc.netLabel} |`,
    );
  }

  lines.push("");
  lines.push(
    `Top two sensitive inputs (±50% on Gross_₹): **${sensitivity.topTwo[0]}**, **${sensitivity.topTwo[1]}**`,
  );
  lines.push("");
  lines.push(
    "| Input | Base | -50% | +50% | Gross ₹ (-50%) | Gross ₹ (+50%) | Swing ₹ |",
  );
  lines.push("|---|---|---|---|---|---|---|");

  for (const row of sensitivity.rows) {
    lines.push(
      `| \`${row.symbol}\` | ${row.baseValue} | ${row.lowValue} | ${row.highValue} | ${fmtRs(row.lowGrossRs)} | ${fmtRs(row.highGrossRs)} | ${fmtRs(row.swingGrossRs)} |`,
    );
  }

  return lines.join("\n");
}

export function extractImpactMarkerBlock(markdown: string): string | null {
  const beginIdx = markdown.indexOf(IMPACT_BEGIN_MARKER);
  const endIdx = markdown.indexOf(IMPACT_END_MARKER);
  if (beginIdx === -1 || endIdx === -1 || endIdx <= beginIdx) {
    return null;
  }
  return markdown.slice(beginIdx + IMPACT_BEGIN_MARKER.length, endIdx).trim();
}

export function replaceImpactMarkerBlock(
  markdown: string,
  rendered: string,
): string {
  const beginIdx = markdown.indexOf(IMPACT_BEGIN_MARKER);
  const endIdx = markdown.indexOf(IMPACT_END_MARKER);
  if (beginIdx === -1 || endIdx === -1 || endIdx <= beginIdx) {
    throw new Error(
      `Missing ${IMPACT_BEGIN_MARKER} / ${IMPACT_END_MARKER} markers in docs/05`,
    );
  }
  const before = markdown.slice(0, beginIdx + IMPACT_BEGIN_MARKER.length);
  const after = markdown.slice(endIdx);
  return `${before}\n\n${rendered.trim()}\n\n${after}`;
}
