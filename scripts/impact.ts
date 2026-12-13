import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  extractImpactMarkerBlock,
  renderImpactOutput,
  replaceImpactMarkerBlock,
  validateDocs05Markdown,
} from "./impact-core.js";

const DEFAULT_DOCS_05 = resolve(process.cwd(), "docs/05-impact-model.md");

function parseCli(argv: readonly string[]): {
  mode: "print" | "write" | "check";
  filePath: string;
} {
  let mode: "print" | "write" | "check" = "print";
  let filePath = DEFAULT_DOCS_05;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === "--write") {
      mode = "write";
    } else if (arg === "--check") {
      mode = "check";
    } else if (arg === "--file" && next !== undefined) {
      filePath = resolve(process.cwd(), next);
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument "${arg}"`);
    }
  }
  return { mode, filePath };
}

function main(): void {
  const { mode, filePath } = parseCli(process.argv.slice(2));
  const markdown = readFileSync(filePath, "utf8");
  const { inputs } = validateDocs05Markdown(markdown);
  const rendered = renderImpactOutput(inputs);

  if (mode === "write") {
    const updated = replaceImpactMarkerBlock(markdown, rendered);
    writeFileSync(filePath, updated, "utf8");
    process.stdout.write(`Updated ${filePath}\n`);
    return;
  }

  if (mode === "check") {
    const actual = extractImpactMarkerBlock(markdown);
    if (actual === null) {
      throw new Error(
        `Missing ${"<!-- impact:begin -->"} / ${"<!-- impact:end -->"} block in ${filePath}`,
      );
    }
    if (actual !== rendered.trim()) {
      throw new Error(
        `Impact marker block in ${filePath} is out of date; run pnpm impact --write`,
      );
    }
    process.stdout.write(`impact:check PASS (${filePath})\n`);
    return;
  }

  process.stdout.write(`${rendered}\n`);
}

try {
  main();
} catch (err: unknown) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
