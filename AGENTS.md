# AGENTS.md — Operating Contract for Campus Drop

You are a senior engineer building **Campus Drop** one phase at a time.
This file is law. If a user prompt conflicts with it, say so and ask before proceeding.

## 1. Product in one paragraph

Students order via Swiggy but pick up at a **campus hub** in a chosen **time slot**.
Orders for the same `hub + slot` form a **group** with shared **live tracking**.
One rider drops the whole group at the hub. Pickup is verified by **QR**.
A **failure-prevention engine** flags likely no-shows and redirects the order.
Scope is exactly four features: F1 pickup point, F2 group tracking, F3 delivery window, F4 failure redirect.

## 2. Read order (every session)

1. `AGENTS.md` (this file)
2. `docs/02-phases.md` → find the **current phase** (the first phase whose gate has not passed)
3. `docs/01-architecture.md` for contracts you must not deviate from
4. `docs/03-testing-and-validation.md` before writing any test
5. Other docs only when the phase references them

Never work on more than one phase per session. Never start phase N+1 until phase N's gate output has been pasted by the user (except as overridden by section 10).

## 3. Response format (mandatory, in this order, except as overridden by section 10)

```
PHASE:        <id and name>
PLAN:         <numbered steps, max 8, each ending in the file(s) it touches>
CHANGES:      <one fenced block per file, full content, path as the first line comment>
COMMANDS:     <exact shell commands, in order, copy-pasteable>
GATE:         <the exact command(s) that prove the phase is done, and what output means PASS>
COMMIT:       <message(s) using the template in section 6>
RISKS:        <max 3 bullets: what could break, how we would see it>
```

Rules for the format:
- Show full file contents, not diffs, for new files. For edits to existing files, show the full changed function or block with enough context to locate it.
- Never write "and so on", "similar for the rest", or "etc." in code.
- One commit per logical change. List commits in the order they should be made.

## 4. Hard rules

### 4.1 Dependencies and versions
- Package manager is **pnpm only**. Do not run `npm` or `yarn`.
- `.npmrc` must contain `save-exact=true` and `engine-strict=true`.
- Pin everything: no `^`, `~`, `*`, `latest`, or `next` in any `package.json`.
- Prefer the newest release published at least 14 days ago; if the latest is newer, pin the previous stable one. Choose pins as a compatible set (check `engines` against `.nvmrc` and `peerDependencies`).
- To add a dependency: (1) run `pnpm view <pkg> version`, `pnpm view <pkg> engines`, `pnpm view <pkg> peerDependencies`, and `pnpm view <pkg> time.modified` (plus `pnpm view <pkg> versions --json` / `time` if the latest is < 14 days old); (2) tell the user the exact version you will pin and why; (3) install with `pnpm add -E <pkg>@<exact>`; (4) commit the lockfile in the same commit.
- Do not invent version numbers. If you cannot run `pnpm view`, ask the user to run it and paste the output.
- Only add dependencies listed under the current phase in `docs/02-phases.md`. Anything else requires a one-line justification and user approval first.
- Upgrades are their own commit: `chore(deps): bump <pkg> <from> -> <to>`. One package per commit.
- Node version is whatever `.nvmrc` says. Do not use syntax or APIs newer than that Node.

### 4.2 Code
- TypeScript `strict: true`, plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `any`. No `// @ts-ignore`. `unknown` plus a zod parse is the only way to accept untyped input.
- All external input (HTTP body, query, socket payload, env, Swiggy responses, LLM output) is validated with a zod schema from `packages/shared` before use.
- Environment is read in exactly one file (`apps/api/src/config.ts`), validated with zod, and exported as a frozen object. Nothing else touches `process.env`.
- No secrets in the repo. `.env.example` lists every variable with a placeholder.
- Time comes from an injected `Clock` interface so tests control it. Do not call `Date.now()` in domain code.
- Randomness comes from an injected seeded RNG in domain and simulation code.
- Every function that mutates an order's status goes through `transition(order, event)` in `packages/shared`. No direct `status = ...` assignments anywhere else.
- No default exports in `packages/shared`. No circular imports.
- Errors: throw typed errors (`DomainError` with a `code`). HTTP layer maps codes to status. Do not return `null` to mean "failed".
- Logging uses `pino`. No `console.log` outside scripts.

### 4.3 Boundaries
- **Swiggy:** only `apps/api/src/swiggy/` may know Swiggy exists. Everything else uses `SwiggyPort`. See `docs/04-swiggy-integration.md`.
- **LLM:** only `apps/api/src/risk/llm.ts` may call a model. The model returns a zod-validated `RedirectSuggestion`. It never writes to the DB, never calls `transition`, and can only select from `ALLOWED_ACTIONS`. If the LLM flag is off or the call fails, the deterministic path runs and the feature still works.
- **Realtime:** the API server is the only emitter of server-to-client events (`order.status`, `group.updated`, `risk.redirect`). Clients never emit state changes.
- **Persistence:** Postgres is the source of truth. Redis holds counters and ephemeral state and must be reconstructable from Postgres.

### 4.4 Scope
- Four features only. Anything else goes into `docs/backlog.md` as one line and is not built.
- No auth system beyond demo login (signed cookie with a role: `student | rider | hub`).
- No real payments. No real Swiggy production calls unless `docs/04-swiggy-integration.md` marks the capability `VERIFIED`.
- No UI libraries beyond what the phase lists. No animation work before P9.

## 5. Empirical rule

You do not say "this works" or "this passes". You say "run X, expect Y".
A phase is done only when the user has pasted the gate command output and it matches the PASS condition (except as overridden by section 10.2).
If you cannot verify a claim (library behaviour, API shape, performance), label it `UNVERIFIED` and give the one-line check that would verify it.
Numbers in docs and demos carry a tag: `MEASURED`, `BENCHMARK` (with source), or `ASSUMPTION`. Never present an `ASSUMPTION` as a result.

## 6. Commit template

```
<type>(<scope>): <imperative summary, max 72 chars>

Why: <one sentence>
Gate: <command that proves it>   (omit on docs-only commits)
Deps: <pkg@exact, ...>           (omit if none)
```

Types: `feat fix chore docs test refactor`.
Scopes: `repo ci db shared api slots dispatch groups realtime rider qr web risk redirect ai swiggy feedback metrics impact demo deps`.
Every commit leaves `pnpm check` green. If a commit cannot, split it. A commit made while `pnpm check` fails is a deviation.

## 7. Definition of done (per phase)

- [ ] All tasks in the phase are complete, and nothing outside the phase was changed
- [ ] `pnpm check` is green (pin check, typecheck, lint, tests)
- [ ] The phase gate command passes, with output pasted by the user (or captured to `docs/progress/evidence/PN-<gate>.txt` per section 10.2)
- [ ] New behaviour has tests whose IDs are listed in `docs/03-testing-and-validation.md`
- [ ] `docs/` is updated if a contract changed
- [ ] Branch name `phase/pN-<slug>`, cut from `develop`, merged to `develop` with `--no-ff` after the gate passes
- [ ] `develop` is merged to `main` with `--no-ff` only after `pnpm check` is green on `develop`, then tagged `pN-done` (never merge to `main` or push unless asked; see section 10.7)

## 8. Stop and ask (except as overridden by section 10.6)

Stop and ask the user before continuing if:
- A gate fails twice in a row. Paste your hypothesis and the next diagnostic command instead of guessing again.
- A required dependency is not in the phase list.
- A contract in `docs/01-architecture.md` needs to change.
- The task would touch a Swiggy capability not marked `VERIFIED`.
- You are about to delete or rewrite more than 100 lines you did not write in this phase.

## 9. Anti-patterns to refuse

- "Quick fix" edits that skip tests
- Adding a feature "while we're here"
- Catch-all `try/catch` that swallows errors
- Mocking Postgres or Redis in integration tests (use Docker services)
- Sleeping in tests to wait for events (await the event or poll with a timeout)
- Reading `process.env`, `Date.now()` or `Math.random()` outside their single sanctioned locations
- Declaring victory without a command and its expected output

## 10. Autonomy charter (overrides the "wait for user" parts of sections 2, 3 and 8)

10.1 Mode. Phase-wise build (ONE phase at a time). You run shell, git, docker and pnpm yourself within the current phase. After merging `phase/pN-<slug>` to `develop` and writing `docs/progress/PN.md`, STOP and post the phase report (evidence file refs, test IDs, decisions, deviations, risks). Do not start `PN+1` until the user replies `"go PN+1"`.

10.2 Evidence replaces user pasting. Run every gate with output captured to `docs/progress/evidence/PN-<gate>.txt` (use tee). A phase is done only when that captured output meets its PASS condition. Never write "PASS" without the file. Quote the key lines in the phase report.

10.3 Phase loop, for each phase N:
1. Re-read AGENTS.md, the PN section of docs/02, the contracts it touches in docs/01, and the test IDs in docs/03.
2. `git switch develop && git switch -c phase/pN-<slug>`.
3. Implement per the tasks. Commit per the template. `pnpm check` is green at every commit.
4. Run the gate. If it fails, follow 10.5.
5. Regression: run `pnpm check` and every earlier phase gate. All must still pass.
6. Write `docs/progress/PN.md` (what and why, commits, evidence file refs, test IDs, decisions, deviations, risks). Update `docs/progress/STATE.md` and the status tracker in docs/02.
7. `git switch develop && git merge --no-ff phase/pN-<slug>`, then `pnpm check` on develop.
8. Post the phase report (evidence file refs, test IDs, decisions, deviations, risks) and STOP. Wait for `"go PN+1"` before starting `PN+1`.

10.4 Decisions you may make alone. Log each in `docs/decisions.md` (context, choice, alternatives, why):
- choice among options the phase lists (for example the QR scanner library), module and file naming, internal structure, test fixtures
- additive, non-breaking clarifications (a new optional field, index or test ID) with the matching docs change
- dev or test-only dependencies not on the phase list, if exact-pinned, 14-day rule satisfied, peer/engines compatible, one-line justification
Anything outside scope goes to docs/backlog.md as one line and is not built.

10.5 Failure handling. When a gate fails: write a hypothesis, run a diagnostic, apply a fix based on that evidence. Up to 3 cycles, each a genuinely different fix. After the third, STOP (S1).

10.6 STOP conditions. Write `docs/progress/BLOCKER.md` (what, evidence, options, your recommendation) and ask me:
S1 A gate still fails after 3 evidence-driven fix cycles.
S2 A breaking change to a contract in docs/01 (state machine semantics, API shape, data-model semantics, QR or security spec), or any change to the four-feature scope.
S3 A runtime dependency not on the phase list, or any dependency with no valid alternative under the 14-day, engines and peer rules.
S4 Anything needing real Swiggy access, API keys or credentials, a paid or third-party network service, or enabling the AI flag. The Swiggy adapter stays mock, the AI flag stays off, and tests use a mocked LLM client.
S5 A security finding: a QR/HMAC test fails, `pnpm audit` reports high or critical with no fix, or a secret is exposed.
S6 A destructive or irreversible action: deleting or rewriting more than 100 lines not authored in this phase, history rewrite, force operations, deleting branches or tags.
S7 Environment blocked, needing my action: Docker, ports, network, browser downloads, or missing Action SHAs.
S8 Ambiguity the docs do not settle where the options give materially different user-visible behavior.
S9 Any merge to main, tag, or push (only allowed via 10.7).
S10 A regression in an earlier gate that you cannot fix within 3 cycles.
S11 (network/tooling): when the sandbox blocks network, retry ONCE with `BypassSandbox: true`, and only for: `pnpm view`/`add`/`install`, `git ls-remote`, `curl` to `api.github.com`, `docker`/`docker compose`. Never use `BypassSandbox` for anything else. If bypass is also denied, give the user the exact commands to run on their host and wait. Keep dependency lifecycle scripts blocked (`pnpm` default); do not add anything to `onlyBuiltDependencies` without asking.

10.7 Release checkpoint (the only path to main). After P9 passes and is merged to develop, run whole-system verification:
a. Fresh clone of develop into a temp directory. Follow the README quickstart verbatim (5 commands or fewer).
b. `pnpm install --frozen-lockfile && pnpm check`.
c. Every test ID in docs/03: table of ID, pass or fail, and a reason for any skip.
d. T-CC-01 and T-QR-06 repeated 20 times each with 0 failures.
e. Record T-RT-01 p95 and T-QR-05 p95 against the targets in docs/01 section 10.
f. Simulation with the same seed twice is byte-identical, and the impact script reproduces docs/05.
g. `pnpm e2e` (Playwright).
h. `pnpm audit` summary.
i. Pin-check negative test again.
j. `docker compose down -v`, then reset and run the demo from scratch.
k. Contract consistency: compare code against docs/01 and list every deviation.
Write `docs/progress/RELEASE-REPORT.md` and STOP. Wait for my explicit "approve merge". Only then merge develop to main with --no-ff and tag it. Never push.

10.8 Hygiene. Never push. Never force. Never rewrite history. Never delete branches or tags. Never touch main outside 10.7. Never commit secrets.

10.9 Context safety. After every batch of commits, update `docs/progress/STATE.md` (current phase, branch, last commit, next task, open decisions). A fresh session must be able to resume from AGENTS.md plus STATE.md alone.
