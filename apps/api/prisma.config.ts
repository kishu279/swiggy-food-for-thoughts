import { defineConfig, env } from "prisma/config";

try {
  process.loadEnvFile("../../.env");
} catch {
  // .env is optional (e.g. CI provides DATABASE_URL via environment)
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
