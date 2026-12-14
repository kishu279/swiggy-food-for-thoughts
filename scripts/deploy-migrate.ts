import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const FORBIDDEN_DB_SUFFIXES = ["_test", "_e2e", "_sim", "_drift"];

function main(): void {
  const confirm = process.env.DEPLOY_CONFIRM;
  if (confirm !== "yes") {
    throw new Error(
      'Refusing migration: set DEPLOY_CONFIRM=yes explicitly before running "pnpm deploy:migrate".',
    );
  }

  const rawUrl = process.env.DATABASE_URL?.trim();
  if (!rawUrl) {
    throw new Error("DATABASE_URL is required in the environment.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }

  const dbName = parsed.pathname.replace(/^\//, "");
  if (!dbName) {
    throw new Error("DATABASE_URL must specify a database name.");
  }

  for (const suffix of FORBIDDEN_DB_SUFFIXES) {
    if (dbName.endsWith(suffix)) {
      throw new Error(
        `Refusing deploy migration against scratch/test database "${dbName}".`,
      );
    }
  }

  const port = parsed.port || "5432";
  console.log(
    `Running Prisma migrate deploy against host=${parsed.hostname}:${port} database=${dbName}`,
  );

  execFileSync(
    "pnpm",
    ["--filter", "@campus-drop/api", "exec", "prisma", "migrate", "deploy"],
    {
      cwd: resolve(process.cwd()),
      env: process.env,
      stdio: "inherit",
    },
  );
}

main();
