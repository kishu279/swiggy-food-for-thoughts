import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  buildWebForE2e,
  ensureE2eInfraReady,
  resolveE2eEnv,
  startE2eApiServer,
  startE2eWebPreview,
} from "./e2e-harness.js";

async function main() {
  const envCfg = resolveE2eEnv();
  await ensureE2eInfraReady(envCfg);
  buildWebForE2e(envCfg);

  const api = await startE2eApiServer(envCfg);
  const web = await startE2eWebPreview(envCfg);

  try {
    const pwBin = resolve(process.cwd(), "node_modules/.bin/playwright");
    execFileSync(pwBin, ["test"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        E2E_API_URL: envCfg.apiUrl,
        E2E_WEB_URL: envCfg.webOrigin,
      },
      stdio: "inherit",
    });
  } finally {
    await web.stop();
    await api.stop();
  }
}

void main();
