# AgentConnect Maintainability Plan

**Status:** Planned. No milestone has started. Figures are from commit `655c5d27f` (2026-12-28).

> Related documents:
> [maintainability-plan-milestones.md](maintainability-plan-milestones.md),
> [architecture.md](architecture.md),
> [daemon-detailed-design.md](daemon-detailed-design.md),
> [control-plane-implementation.md](control-plane-implementation.md),
> [integration-plugin-architecture.md](integration-plugin-architecture.md).

Split AgentConnect's largest files in small, behavior-preserving steps, so a change stays small and local. The structure underneath is sound, and much of it already points this way.

## Five-minute path

1. Look at [the plan in pictures](#the-plan-in-pictures).
2. Read [the plan at a glance](#the-plan-at-a-glance).
3. Open [maintainability-plan-milestones.md](maintainability-plan-milestones.md) for the ordered PRs and the checks for each.

## Why

A few very large files do many jobs, so a small change is harder to read, test and merge than it needs to be. At commit `655c5d27f` (2026-12-28):

- `packages/daemon/src/daemon.ts` is **39,231 lines**. Its one class, `Daemon`, is 37,119 lines with 1,163 methods and 395 fields.
- It was 16,523 lines on 2026-08-01, so it more than doubled in five months.
- It was touched by **556 of 2,279** non-merge commits since 2026-10-01 (24%). That share is already moving: 33% in October, 17% in December.
- Daemon tests reach into private members **4,768 times**, to about 350 distinct names. This is a broad text search for `as any).member` in `packages/daemon/test`. A narrower search for daemon-named variables gives 4,368.
- Other large files: `store/local-store.ts` (12,154 lines), `persistence/ports.ts` (11,013), web `lib/api.ts` (10,530), `http/dto/index.ts` (6,460), `http/routes/agents.ts` (6,210).
- **112 of 3,444** source files are over 1,000 lines (tracked JavaScript and TypeScript, leaving out tests, fixtures, generated files and type declarations).
- No lint rule limits file size, import cycles or imports across layers, and the `correctness` lint group is off.

## What works and stays

- `protocol`, `message` and `connection`: pure, shared, tested packages.
- The platform registries (one lookup table of chat platforms or code hosts).
- One composition root (the place that builds and connects parts) in the control plane, with ports (interfaces for swappable dependencies).
- Control plane tests against real Postgres.
- Strict TypeScript everywhere, little copy-paste (0.98%), and small runtime import cycles (the big ones are type-only).
- Written design documents, and TLA+ models of the delicate protocols that CI checks.

The plan continues work already under way:

- Platform reply drawing already lives in `platforms/<name>/turn-output.ts`.
- Code host turn output is registered per provider through `codehost/turn-final.ts`.
- Chat platform code already sits in per-platform modules behind published contracts, and `AGENTS.md` says core should not know platform names.

## The plan at a glance

A ratchet is a lint or script check that blocks new violations and tolerates the existing ones. Sizes (S to XL) and PR counts are estimates.

| Milestone                       | Goal                                                         | Size | PRs (estimate) | Depends on            |
| ------------------------------- | ------------------------------------------------------------ | ---- | -------------- | --------------------- |
| M0 Guardrails                   | Nothing gets worse, and import cycles reach zero             | M    | 11 to 13       | Nothing               |
| M1 Control plane and web splits | Split the easy large files; exports unchanged                | M    | 4              | M0                    |
| M2 Daemon test facade           | Private access from tests is visible and typed               | L    | 5              | M0                    |
| M3 Daemon extraction            | `daemon.ts` becomes wiring only                              | XL   | 24 or more     | M2 (except the pilot) |
| M4 Web app layout               | The folder is the URL                                        | L    | 8 or more      | M1                    |
| A Shared contracts              | API shapes written once, both sides generated                | L    | 6 or more      | M1                    |
| B Use-case layer                | Named actions, typed errors, one place for permission checks | L    | 12 or more     | M1; easier after A    |
| C Boundaries with no exceptions | No wrong-way imports, enforced by lint                       | L    | 9 or more      | M3                    |
| D Console capabilities          | The console offers only what a platform can do               | M    | 4              | M3                    |

M1 and M2 run side by side, and M4 runs beside M2 and M3. A, B, C and D follow, in that order. Each milestone is useful on its own.

### First two PRs

1. **Import cycle ratchet** (M0): `import/no-cycle`. The 54 existing violations in 43 files are recorded as a baseline, the web package's `lint` script is fixed to read it, and M0 then burns the baseline down to zero.
2. **Sandbox skill reconcile methods** (first M3 slice): 8 methods, about 320 lines, move from `daemon.ts` into `packages/daemon/src/skills/`. It lands ahead of the test facade, so its 3 test files change to call the moved code, and the PR lists every edited test line.

### Target layout

The daemon and control plane use three top-level folders:

| Folder            | What it holds                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/`           | What the product does, one folder per feature (turns, conversations, approvals, tasks, memory and so on). A turn is one run of an agent, from request to delivered answer. |
| `adapters/`       | Things you add more of (platforms, triggers, runtimes, sandboxes, code hosts, sign-in), each behind a contract                                                             |
| `infrastructure/` | What keeps the process alive (storage engine, links between services, HTTP, process handling)                                                                              |

- `core` uses an adapter only through its contract. Adapters never import `core`. Infrastructure imports neither.
- `daemon.ts` and `container.ts` only wire parts together.
- Adapters are folders, not packages. This agrees with decision D1 in [integration-plugin-architecture.md](integration-plugin-architecture.md).
- A platform adapter owns its table code in its own folder (the WeChat tables, web chat's grant ledger). The connection and migration runner stay in `infrastructure/`.
- The web app follows Next.js: **the folder is the URL**. Each console section under `app/(console)/[slug]/` owns its `page.tsx`, `_components/` and `_lib/`. Pieces used by two or more sections live in `components/` or `lib/`. A section never imports from another section.
- Two choices change rules in `AGENTS.md`: platform React code moves under the `integrations/` section, and web chat becomes a platform adapter. Each PR that moves code updates the matching `AGENTS.md` rule.

### How the work lands

- At most **three refactor PRs open at once** across the plan, and never two touching the same oversized file.
- Pure moves go in their own PR, separate from behavior changes.
- Tests record behavior first, then the code moves.
- Contributing rules apply: conventional titles, the harness and model footer, and the Apache-licensed core only.

## Testing approach

- Before code moves, a separate PR adds tests for any behavior of that slice that nothing covers. The move then edits no test beyond imports and facade entries (the facade is one typed helper listing what tests may reach). The pilot is the one exception.
- M0 adds the Vitest coverage package (`@vitest/coverage-v8`) as a dev dependency, with a script. There is no CI gate. Each move PR attaches the coverage report.
- Daemon and control plane tests sort into `test/unit/` and `test/integration/`, mirroring `src/`. Web tests stay beside their source.
- Four ratchets: no private access from tests, no mocking a package's own modules, no real sleeps, tests live in the tier folders.
- A short testing guide in `docs/` gives three style rules as guidance: four phases (setup, exercise, verify, teardown) with one action per test, names that describe behavior, and every fix has a test that fails without it.
- A replay harness (replays recorded turns and compares results) gates the turn engine move.
- Two smoke tests (quick checks of the main flows): the console in a browser before M4, and the daemon with the control plane before C.

## How progress is measured

Baselines are from 1 to 28 December 2026 or from the commit above, mostly search or script estimates.

| Objective and measure                                                                  | Now              | Target      | By   |
| -------------------------------------------------------------------------------------- | ---------------- | ----------- | ---- |
| **1. A change is small and local**                                                     |                  |             |      |
| Lines in the files a bug fix touches (upper quartile)                                  | 19,104           | Under 5,500 | M3   |
| Bug fixes touching a file over 100 KB                                                  | 46%              | 31%         | M3   |
| API shape changes also hand-edited in web                                              | 63%              | Under 10%   | A    |
| **2. Each job lives in one place**                                                     |                  |             |      |
| Platform-name checks outside platform folders (**rough** text search, needs a recount) | About 80         | 0           | C, D |
| Hand-written error replies in control plane routes                                     | 1,215            | Under 100   | B    |
| **3. Behavior can be proven by tests, from the outside**                               |                  |             |      |
| Daemon test files that boot a whole daemon                                             | 25% (226 of 911) | Under 10%   | M3   |
| Private accesses from daemon tests (text search)                                       | 4,768            | 0           | M3   |
| Web test files that mock the app's own modules (text search)                           | About 330        | 0           | M4   |

## How to verify the numbers

Figures were read at commit `655c5d27f`. History figures cover 1 to 28 December 2026 unless stated. From the repository root:

```bash
wc -l packages/daemon/src/daemon.ts
# private accesses, broad text search (4,768)
grep -rohE 'as any\)\??\.\w+' packages/daemon/test | wc -l
# source files over 1,000 lines, then all counted (112 3444)
git ls-files | grep -E '\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$' | grep -vE '\.(test|spec)\.|/(test|fixtures|testing|__mocks__)/|generated|/dist/|\.d\.ts$' | xargs wc -l | awk '$2!="total"{n++; if($1>1000)k++} END{print k, n}'
# daemon test files that build a whole Daemon (226), of 911
grep -rlE 'new Daemon\(' packages/daemon/test --include='*.test.ts' | wc -l
# hand-written error replies in control plane routes (1,215)
grep -rnE '\.(code|status)\([45][0-9][0-9]\)' packages/control-plane/src/http/routes --include='*.ts' --exclude='*.test.ts' | wc -l
```

- Most counts are text searches or short scripts, not compiler analysis, so treat them as close estimates.
- The platform-name check count (about 80) is rough and needs a recount.
- The history measures (lines a fix touches, API hand edits) come from [maintainability-plan-history-metrics.py](maintainability-plan-history-metrics.py). It needs only git and a clone with history.
- PR counts, sizes and targets are estimates. The rules have not been tried in full.
- Flakiness and test run time were not measured.

## The plan in pictures

Eight hand-drawn pages. The text of this document and of the milestones file is the authority; the pages are a summary.

![Summary: daemon.ts, 39,231 lines, sorted onto three shelves (core, adapters, infrastructure), and what already works and stays](maintainability-plan-poster-1.png)

![What the structure costs today, with figures from the code](maintainability-plan-poster-2.png)

![The daemon and control plane layout: a wiring file and three shelves](maintainability-plan-poster-3.png)

![The web app layout: the folder is the URL](maintainability-plan-poster-4.png)

![The road: nine milestones, their sizes and order](maintainability-plan-poster-5.png)

![How the work is tested: tests first, then the move](maintainability-plan-poster-6.png)

![How progress is measured: three aims with a current count and a target each](maintainability-plan-poster-7.png)

![Sources, the commands behind the counts, and what is not verified](maintainability-plan-poster-8.png)

## Known unknowns

- **No measure for follow-up fixes.** "Features that need a follow-up fix within 30 days" was tried from git history and dropped: matching a fix to a feature by shared files gives 75% to 96% depending on the rule, which says more about the rule than the code.
- **Concurrency and ordering** in the daemon split, including formally modeled (TLA+) paths. Tests come first, model references move with the code, and the turn engine goes last.
- **Merge conflicts.** An earlier replay of December's changes suggests this work may not reduce them much.
- **Boundary tool.** Whether lint alone can express the layer rules, or a new dependency such as dependency-cruiser is needed, is settled in the M0 boundary PR.
- **Ratchet baselines.** The cycle baseline uses an oxlint flag (`--suppress-all`) that `--help` does not list. How the other ratchets record theirs is settled in their PRs.
- **Some folder homes** (for example artifacts, skills and code review orchestration) are judgment calls to check during M3.
- **Web file sorting.** How many files belong to each console section is counted in M4.
