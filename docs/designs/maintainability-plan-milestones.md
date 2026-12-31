# AgentConnect Maintainability Plan: Milestones

The reasons and figures are in [maintainability-plan.md](maintainability-plan.md).

**Terms**

- A **ratchet** blocks new violations and tolerates old ones.
- A **facade** is one typed test helper listing what tests may reach.
- A **forwarding file** re-exports old names so imports and test mocks keep working.
- All PR counts and sizes (S to XL) are estimates. Numbered items are in order.

**Rules for every milestone**

- At most three refactor PRs open at once across the plan, and never two touching the same oversized file.
- A PR that moves code updates the matching `AGENTS.md` rule in the same PR.
- The **Verification** lists hold only the checks specific to that work, on top of the standard gates. Commands run from the repository root. "(command to be confirmed in the PR)" marks a check that depends on a name or tool not yet chosen.

## M0: Guardrails

**Title:** `Phase 0: Guardrails`

**Description:**
Stop the structure from getting worse, and clear the existing import cycles. No lint rule limits file size, import cycles or layer imports today. Plan: [maintainability-plan.md](maintainability-plan.md). Done when CI fails on any new violation, import cycles are at zero with no cycle baseline, the `correctness` lint group is on, and the 1,000-line ratchet is in force.

**Size:** M, about 11 to 13 PRs (estimate). **Depends on:** nothing.

1. **Ratchet import cycles with `import/no-cycle`.** Pilot. Records the existing violations as a baseline and fixes the web package's `lint` script to read it.
2. **Add the coverage tool.** `@vitest/coverage-v8` as a dev dependency, at the same version as `vitest` (5.1.2 today), plus a script. No CI gate.
3. **Burn the cycles down to zero.** One PR per package, 4 to 6 PRs (estimate). The last one deletes the baseline.
4. **Cap file and function size.** 1,000 lines per file, with a recorded line count for each oversized file so it cannot grow.
5. **Ratchet package, layer and platform-folder boundaries.** Block new wrong-way imports (ones that break the direction rules) and new platform code outside its folder.
6. **Add four test ratchets.** No private access, no mocking own modules, no real sleeps, tests in tier folders (daemon and control plane only).
7. **Turn on the `correctness` lint group.**
8. **Add one local CI command and a short testing guide.** The command runs what CI runs; the guide gives three style rules as guidance.

**Parallel:** 2 to 8, after 1, within the cap.

Cycles to clear (`import/no-cycle`, oxlint 1.99.0, commit `655c5d27f`). A tangle is one group of files that import each other.

| Package       | Tangles | Files  | Violations |
| ------------- | ------- | ------ | ---------- |
| daemon        | 6       | 18     | 21         |
| web           | 2       | 16     | 23         |
| cli           | 1       | 4      | 4          |
| control-plane | 1       | 3      | 4          |
| protocol      | 1       | 2      | 2          |
| **Total**     | **11**  | **43** | **54**     |

**Verification**

- Pilot: the baseline lists 43 files and 54 violations. `jq 'length' oxlint-suppressions.json` and `jq '[.[]["import/no-cycle"].count // 0] | add' oxlint-suppressions.json`.
- Pilot: `pnpm --filter @agentconnect.md/web lint` passes. Today it reports the cycles with a root baseline in place.
- Each burn-down PR: the violation count falls by that package's row, and no entry is added.
- Last burn-down PR: `test ! -e oxlint-suppressions.json` succeeds and `pnpm lint` still passes.
- Coverage PR: `pnpm --filter @agentconnect.md/daemon exec vitest run --coverage.enabled --coverage.include='src/skills/**' test/sandbox-skill-reconcile.test.ts` prints a report (command to be confirmed in the PR).
- Each ratchet: a planted violation is reported, added as a case in `scripts/lint-guards.test.mjs` and run with `node --test scripts/lint-guards.test.mjs`.
- Size ratchet: adding one line to `packages/daemon/src/daemon.ts` fails, and so does a new 1,001-line file (command to be confirmed in the PR).
- Correctness: `grep -n correctness oxlint.config.mts` no longer shows `'off'`.
- Local CI command: it includes the three scripts CI runs together, `lint`, `format:check` and `typecheck:ci` (command name to be confirmed in the PR).

## M1: Control plane and web splits

**Title:** `Phase 1: Split the easy large files`

**Description:**
Split four large files by feature with exports unchanged: `persistence/ports.ts`, `http/dto/index.ts`, web `lib/api.ts` and `http/routes/agents.ts`. They are 6,210 to 11,013 lines, and these are mechanical moves. Control plane files split out here are created directly in `core/`, `adapters/` and `infrastructure/`. Keep a forwarding file for each split. Done when these files are under the 1,000-line ceiling and no caller changed.

**Size:** M, about 4 PRs (estimate). **Depends on:** M0. **Risk:** merge conflicts.

1. **Split `persistence/ports.ts` by feature.** One file per feature under `core/<feature>/`.
2. **Split `http/dto/index.ts` by feature.** DTOs are the shapes of data sent over the API.
3. **Split web `lib/api.ts` by console section.** Files under `lib/api/`, with a forwarding file at the old path.
4. **Split `routes/agents.ts` into route groups.** Basics, workspace, git, memory, dreams and tasks, under `core/`.

**Parallel:** 1 and 3. Items 2 and 4 go in sequence. Each PR updates any `AGENTS.md` rule that names the old path.

**Verification**

- `wc -l packages/control-plane/src/persistence/ports.ts packages/control-plane/src/http/dto/index.ts packages/control-plane/src/http/routes/agents.ts packages/web/src/lib/api.ts` shows each at 1,000 lines or fewer, and each new file is too.
- Callers and tests are untouched: `git diff --stat origin/main... -- '*.test.ts' '*.test.tsx'` is empty.
- The API description is identical: run `pnpm --filter @agentconnect.md/control-plane openapi:generate` before and after items 2 and 4, saving a copy in between, then `diff` the two copies of `packages/control-plane/openapi.json` (command to be confirmed in the PR).
- The tenancy lint fence follows the routes. `oxlint.config.mts` applies it by path (`http/routes/**`), so item 4 adds the new route paths and a planted `Unscoped` read case for them in `scripts/lint-guards.test.mjs`.
- The oversized-file count falls by four (112 before the plan, text count in the README), if nothing else changes.

## M2: Daemon test facade

**Title:** `Phase 1: Typed test access to the daemon`

**Description:**
Make private access from daemon tests visible and typed before the code moves. A broad text search finds 4,768 private accesses in daemon tests, so moving code first breaks tests in ways that are hard to review. Runs beside M1. Done when every private access to `Daemon` goes through the facade, its size is reported, and daemon and control plane tests sit in tier folders (`test/unit/`, `test/integration/`).

**Size:** L, about 5 PRs (estimate). **Depends on:** M0. **Risk:** low to medium; tests only.

1. **Add a typed test facade.** One helper lists what tests may reach.
2. **Route private accesses through the facade.** A committed codemod (a script that rewrites code) that reviewers can re-run.
3. **Ban direct `as any` access to `Daemon`.** A lint rule, plus shared daemon test setup.
4. **Sort daemon tests into tiers.** `unit/` and `integration/`, mirroring `src/`.
5. **Sort control plane tests into tiers.** Same layout. Updates the test commands described in `AGENTS.md`.

**Parallel:** 1 to 4 land in order; 5 lands beside them.

**Verification**

- The codemod reproduces the PR: running it on the base commit leaves an empty `git diff` against the PR head (script path to be confirmed in the PR).
- `grep -rohE '\(\w*[dD]aemon\w* as any\)\??\.\w+' packages/daemon/test | wc -l` goes from 4,368 to 0 outside the facade. This narrow text search misses other variable names, so the lint rule is the real gate.
- The facade's size is printed in the PR, and from then on its list of members only shrinks (check command to be confirmed in the PR).
- The same tests run before and after the sort: compare `pnpm --filter @agentconnect.md/daemon exec vitest list --filesOnly | wc -l`, and the same for control plane with `--project unit` and `--project integration` (command to be confirmed in the PR).
- Hard-coded test paths are updated: `MOCKING_TESTS`, `WINDOWS_EXCLUDED` and `SHARD_WEIGHTS` in `packages/daemon/vitest.config.ts`, the `eval:*` scripts in the root `package.json`, and the project globs in `packages/control-plane/vitest.config.ts`.
- Control plane unit tests still run without Docker: `pnpm --filter @agentconnect.md/control-plane test:unit`.

## M3: Daemon extraction

**Title:** `Phase 1: Take daemon.ts apart`

**Description:**
Make `daemon.ts` wiring only, because one 39,231-line file holds most daemon behavior. Follows M2, except the skill reconcile pilot, which goes first. Each slice is a coverage PR, then a move PR. The turn engine goes last. Done when `daemon.ts` only builds and connects components, the facade is empty, one path delivers a turn's result, there is one approval system, and one connection map replaces 13.

**Size:** XL, 24 or more PRs (estimate). **Depends on:** M2. **Risk:** high; concurrency and ordering.

Every slice is two PRs. The first adds tests for behavior that nothing covers, with a coverage report attached. The second moves the code and its tests, removes its facade entries, updates the matching `AGENTS.md` rule, and edits no test beyond imports and facade entries. The pilot is the one exception.

1. **Move the sandbox skill reconcile methods to `packages/daemon/src/skills/`.** Pilot, ahead of M2. 8 methods, about 320 lines, using about 22 daemon members through a small host interface (the few things it asks of the daemon). Its 3 test files change only to call the moved code.
2. **Move the remaining platform pass-throughs.** `applySlackAction` and its siblings, into the platform adapters. Updates the daemon path in `AGENTS.md`, "Platform modules".
3. **Move memory and dream passes to `core/memory/`.** About 16 methods and 830 lines, named by about 14 test files (text search).
4. **Replace 13 per-platform connection maps with one.**
5. **Pass `dispatch` one turn request object.** Replaces 9 positional arguments.
6. **Put schedules and webhooks on one trigger path.** In `adapters/triggers/`.
7. **Extract the agent process pool and launch.**
8. **Extract web chat and editor operations.** Web chat becomes a platform adapter and owns its grant ledger table code. Updates "Webchat is core-owned" in `AGENTS.md` and the matching line in the platform design document.
9. **Extract approvals and tasks.**
10. **Move platform table code into its adapter.** The two WeChat tables and five WeChat functions now in `local-store.ts`. The connection and migration runner stay in `infrastructure/`.
11. **Build a replay harness.** Recorded turns replayed and compared, using Vitest file snapshots, a normalizer for ids and timestamps, and recorders around existing fakes. About 600 to 900 lines in 2 to 3 PRs (estimate), no new dependency.
12. **Extract the turn engine.** Several PRs, each passing the replay harness.

**Parallel:** 2 and 8. Items 4, 5, 6 and 12 go in order, and 11 lands before 12. Only one open PR touches `daemon.ts` or `local-store.ts` at a time.

**Verification**

- Every move PR except the pilot: `git diff origin/main... --stat -- 'packages/daemon/test'` shows only files of that slice, and their hunks are imports and facade entries.
- Every move PR: a coverage report for the moved lines before and after, with no line that was covered before left uncovered.
- Every move PR: `wc -l packages/daemon/src/daemon.ts` falls, and the facade list only shrinks.
- Pilot: this returns nothing: `grep -nE 'private (async )?(reportSkillSourceFailures|trackedGitSkillCommit|reconcileClusterSkills|retireShimRootSkills|reconcileMicrosandboxSkills|reconcileSandboxSkills|reconcileSandboxSkillSet|inPodSkillDeps)\(' packages/daemon/src/daemon.ts`
- Pilot: the PR lists every edited test line from `git diff -U0 origin/main... -- packages/daemon/test`. The files are `daemon-lifecycle.test.ts`, `daemon-k8s-mode.test.ts` and `auto-session-coordinator.test.ts`.
- Item 2: `grep -cE 'private async apply(Slack|Telegram|Discord|Feishu)Action' packages/daemon/src/daemon.ts` goes from 4 to 0.
- Item 4: `grep -ciE 'private (readonly )?\w*connByIntegration = new Map' packages/daemon/src/daemon.ts` goes from 13 to 0.
- Item 5: `dispatch` takes one request object, and no call passes `undefined` placeholders (command to be confirmed in the PR).
- Item 10: `grep -cE 'async (get|set|remember)WeChat\w+\(' packages/daemon/src/store/local-store.ts` goes from 5 to 0. Applied migrations are not edited. `pnpm --filter @agentconnect.md/daemon test:store:postgres` passes.
- Item 12: replay snapshots do not change (`git diff --stat -- '*.snap'` is empty), and `grep -nE 'private (async )?(dispatch|dispatchOne|openSession|buildPending|runPromptLoop|settleTurn|onAcpUpdate)\(' packages/daemon/src/daemon.ts` returns nothing.
- End of milestone: the facade is empty and `daemon.ts` is under 1,000 lines, so its recorded size entry is deleted.

## M4: Web app layout

**Title:** `Phase 1: Web console by route`

**Description:**
Make the folder the URL: each console section owns its page and the code only it uses. Today `components/console/` has 407 flat files and `lib/` has 322. Platform React code moves under the `integrations/` section. Follows M1 and runs beside M2 and M3. Start with the smoke test and one small section. Done when `components/console/` is gone, no section imports another, the browser smoke test is in place, and the `lib/api` forwarding file is deleted.

**Size:** L, 8 or more PRs (estimate). **Depends on:** M1. **Risk:** low to medium; many import paths change.

1. **Add a browser smoke test of the console.** A handful of flows, so a page that no longer loads fails the build.
2. **Ratchet web import rules.** No section imports another; `components/` and `lib/` never import `app/`.
3. **Sort console and `lib` files into one-section or shared.**
4. **Move one small section end to end.** Page, `_components/`, `_lib/`; tests use one shared fake server instead of module mocks.
5. **Move the remaining sections, one PR each.** Swap mocks the same way; delete the forwarding file with the last. The `integrations/` PR moves `components/console/platforms/` to `integrations/_components/platforms/` and updates `AGENTS.md` ("Platform modules" paths and "React code stays under `components/`").
6. **Move shared pieces to `components/`.** Shared client and cross-cutting code stay in `lib/`.
7. **Replace `lib/data.ts` and `lib/data-context.tsx` with per-section data hooks.**

**Parallel:** the section PRs in item 5, within the cap.

`LegacyPlaygroundProvider` (in `components/console/playground/LegacyPlaygroundProvider.tsx`) is the default provider and is not being retired: [ahp-adoption.md](ahp-adoption.md) makes its removal conditional and undated. M4 moves it whole with its section and does not split it.

**Verification**

- The browser smoke test passes before and after each section move (command to be confirmed in the PR).
- URLs are unchanged: compare the route list printed by `pnpm --filter @agentconnect.md/web build` before and after.
- Item 2: a planted import from one section into another is reported.
- Each section PR: no test in the moved section calls `vi.mock` on `@/lib/api`. Across the web package, `grep -rlE "vi\.mock\(['\"]@/lib/api" packages/web/src | wc -l` falls from 208 to 0.
- End of milestone: `git ls-files packages/web/src/components/console | wc -l` prints 0, and `ls packages/web/src/lib/api.ts packages/web/src/lib/data.ts packages/web/src/lib/data-context.tsx` finds none of them.

## A: Shared contracts

**Title:** `Shared API contracts`

**Description:**
Write REST (web API) contracts once and generate both sides. The web app copies about 250 data shapes by hand, and nothing in CI catches drift. Follows M1. Choose the package or generator first, then prove it on one small feature before converting the rest. Done when no hand-mirrored shapes remain.

**Size:** L, 6 or more PRs (estimate). **Depends on:** M1.

1. **Choose a shared package or generator.** Add a CI check for stale output.
2. **Convert one small feature end to end.**
3. **Move other hand-copied helpers into `protocol`.**
4. **Convert the remaining features, one PR each.**

**Parallel:** items 3 and 4.

**Verification**

- Stale output fails: regenerate, then `git diff --exit-code` (generator command to be confirmed in the PR).
- Drift fails: renaming one field on the server side of a converted feature breaks `pnpm typecheck` in web.
- Hand-written shapes fall: `grep -rhoE '(interface|type) \w+Dto\b' packages/web/src/lib/api* | sort -u | wc -l` starts at about 250 and reaches 0, apart from generated files.

## B: Use-case layer

**Title:** `Named use cases and typed errors`

**Description:**
Give each product action, such as "move agent", a named use case, so a forgotten permission check is structurally hard. The control plane has 1,215 hand-written error replies, and one 6,210-line file holds 71 routes. The rest of the control plane also moves into `core/`, `adapters/` and `infrastructure/` here, one feature at a time. Follows M1 and is easier after A. Errors and the permission check come first. Done when routes only parse, call a use case and reply.

**Size:** L, 12 or more PRs (estimate). **Depends on:** M1.

1. **Add typed errors.** Keep today's status codes and messages.
2. **Add a shared permission check.** Plus a test that every changing route has one.
3. **Move agent create, update and move into use cases.**
4. **Repeat for integrations, sessions and the remaining features.**

Each feature gets a pure move PR into the new folders, then its use-case PR. The move PR updates the matching `AGENTS.md` rules: the control plane paths under "Platform modules" (`src/platforms/<id>/`, `control-plane/src/{codehost,github,gitlab}/`) and "CP composition" where paths change.

**Parallel:** item 3 and each PR of item 4, after item 2.

**Verification**

- `grep -rnE '\.(code|status)\([45][0-9][0-9]\)' packages/control-plane/src/http/routes packages/control-plane/src/core --include='*.ts' --exclude='*.test.ts' | wc -l` falls from 1,215 to under 100 (skip a folder that does not exist yet).
- Status codes and messages are unchanged: existing route tests change imports only.
- Removing the permission check from one changing route makes the new test fail (test name to be confirmed in the PR).
- Package exports still resolve after each move, with the same export keys: `node -e "for (const v of Object.values(require('./packages/control-plane/package.json').exports)) if (v.development && !require('fs').existsSync('packages/control-plane/' + v.development)) { console.log(v.development); process.exitCode = 1 }"`
- The tenancy lint fence in `oxlint.config.mts` covers every new route path.
- The API description is identical for each pure move (`openapi:generate`, then `diff`).

## C: Boundaries with no exceptions

**Title:** `Zero-exception import boundaries`

**Description:**
Finish the wrong-way import cleanup and turn the lint boundary rule to zero exceptions. Adapters stay folders, which agrees with decision D1 in [integration-plugin-architecture.md](integration-plugin-architecture.md). First add a daemon and control plane smoke test. Done when the wrong-way import count is zero, the boundary rule has no baseline or inline exception, and the smoke test is in place.

**Size:** L, 9 or more PRs (estimate). **Depends on:** M3.

1. **Add a daemon and control plane smoke test.** A handful of flows over their live link.
2. **Move the remaining daemon folders into their homes.** Code hosts, runtimes, sandboxes and infrastructure, where M3 did not move them. Each PR updates the matching `AGENTS.md` paths.
3. **Measure and ratchet wrong-way imports.**
4. **Move misplaced shared types down.** The biggest cheap win.
5. **Replace remaining upward calls with contracts.** Until the count is zero.
6. **Turn the boundary rule to zero exceptions.** Delete its baseline.

Starting point, measured at commit `655c5d27f` with a TypeScript parser over `packages/daemon/src` (value imports only, `daemon.ts` and `index.ts` left out as wiring). Folder classification is partly judgment, so treat these as estimates:

| Direction                   | Import statements                                   | Files |
| --------------------------- | --------------------------------------------------- | ----- |
| core into adapter           | 120 (68 leaving out folders with an uncertain home) | 73    |
| adapter into core           | 252                                                 | 128   |
| infrastructure into core    | 75                                                  | 27    |
| infrastructure into adapter | 52                                                  | 21    |

Of the 120, 19 go to `platforms/read-ports.ts`, which already acts as a contract and stops counting once it is named as one.

**Parallel:** PRs within items 4 and 5, within the cap.

**Verification**

- The smoke test passes before and after each PR (command to be confirmed in the PR).
- The wrong-way count only falls, and ends at 0 (command to be confirmed in the PR).
- The boundary baseline file is deleted, and no inline disable for the boundary rule is left in `packages/*/src` (rule and file names to be confirmed in the PR).
- A planted import from an adapter into `core` fails lint, as a case in `scripts/lint-guards.test.mjs`.
- No new workspace package appears: `ls packages` matches the list before the milestone.

## D: Console capabilities

**Title:** `Console driven by platform capabilities`

**Description:**
Each platform declares what it can do and the console reads that, so unsupported options cannot be offered. This builds on the platform contracts and `packages/protocol/src/platform-manifest.ts` that exist today. Follows M3. Contracts first, then the control plane, then the console. Done when no option is shown that the platform cannot perform.

**Size:** M, about 4 PRs (estimate). **Depends on:** M3.

1. **Define capabilities in each platform contract.**
2. **Report capabilities through the control plane.**
3. **Drive trigger forms from capabilities.**
4. **Replace remaining platform-name checks in the console.**

**Parallel:** items 3 and 4.

**Verification**

- A platform that lacks a capability shows no control for it, with one test per capability (test names to be confirmed in the PR).
- Platform-name checks outside platform folders reach 0: `grep -rnE "[Pp]latform\??\s*[!=]== '(slack|telegram|discord|feishu|lark|webchat|mattermost|linear|googlechat|msteams|wechat|wecom|dingtalk|qq|email)'" packages/daemon/src packages/control-plane/src packages/web/src --include='*.ts' --include='*.tsx' | grep -vE '\.(test|spec)\.|/platforms/' | wc -l`. This text search matches 186 lines at `655c5d27f`. It is wider than the rough figure of about 80 in the README, and some matches may be legitimate.
