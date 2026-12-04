# Decisions Log

| ID | Decision | Context | Choice | Alternatives | Why |
|---|---|---|---|---|---|
| D-001 | esbuild postinstall ignored | `ERR_PNPM_IGNORED_BUILDS` after P0 install | Ignore (`allowBuilds: { esbuild: false }` in `pnpm-workspace.yaml`) | Approve `esbuild` build script | The platform binary arrives via the `@esbuild/*` optional dependency, the script is an optimization only, and install scripts stay deny-by-default. Revisit if `tsx` or `vitest` fail on the esbuild binary. |
