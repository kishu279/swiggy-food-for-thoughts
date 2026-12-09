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

  console.log(
    `\nCampus Drop E2E servers running:\n  Web: ${envCfg.webOrigin}\n  API: ${envCfg.apiUrl} (DEMO_CONTROLS=true)\nPress Ctrl+C to stop.\n`,
  );

  const shutdown = async () => {
    await web.stop();
    await api.stop();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  await new Promise(() => {
    // Hold open until signal
  });
}

void main();
