---
layout: default
title: Testing Conventions
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Testing Conventions

How the test suite is wired, and the conventions that keep it honest. Every project in the monorepo has its own jest project, and the gate runs all of them. Everything here is enforced by a lint rule or a test unless it says otherwise.

(This page deliberately states no file or test COUNT. The two it used to carry — "~970 test files, ~11,000 tests, 18 jest projects" — were all three wrong within weeks, because nothing could keep them true. A number in a doc is only worth writing when a test holds it there.)

## Highlights

- **Never mock a module with a bare object literal.** `jest.unstable_mockModule` replaces the *entire* namespace, so a forgotten export becomes `undefined` and breaks an unrelated change later. Spread the real module, or use `stubModule`. A lint rule fails the build on this.
- **Authorization gates run for real.** Controller suites get the real gate module with nothing faked. When ~50 suites used to stub it, 11 suites covering admin-gated endpoints had never once constructed an authorized caller.
- **Coverage thresholds are a ratchet, not a target.** Never lower one to make a red build green.
- **Tests are type-checked**, at zero errors — not a ratchet. `build` fails on any test type error.
- **`docs/permission-contract.md` is the reviewable artifact.** Generated route tables make permission *weakening* invisible; the hand-written contract forces a human edit in the same commit.
- **Guards state what they do not prove.** A green audit-parity run is not audit-emission coverage, and the file says so.
- **A gated suite fails rather than skips in CI**, so a green run always means the suite actually ran.

## Overview

This is a contributor's guide for anyone writing or debugging tests in this repo. It is organized as: how the suite is wired, how to run it, then the individual conventions and the traps that have each cost someone a day.

The through-line is that a test which *looks* like it covers something must actually cover it. Most of the rules below exist because a plausible-looking shortcut silently disabled the thing under test — and the fix was a mechanical guard rather than a note asking people to be careful.

### Contents

- [Module mocks: always spread the real module](#module-mocks-always-spread-the-real-module)
- [The shared mock factories](#the-shared-mock-factories)
- [Authorization gates run for real](#authorization-gates-run-for-real)
- [Coverage thresholds](#coverage-thresholds)
- [When integration tests run](#when-integration-tests-run)
- [Deploy contracts](#deploy-contracts)
- [The permission contract](#the-permission-contract)
- [Parity mechanisms](#parity-mechanisms)
- [Tests are type-checked](#tests-are-type-checked)
- [Mock hygiene](#mock-hygiene)
- [Traps worth knowing](#traps-worth-knowing)
- [Manual passkey checks on an iPhone or iPad](#manual-passkey-checks-on-an-iphone-or-ipad)

## How it works

1. **One jest project per package and service**, configured through `.projenrc.ts` rather than per-project hand-editing, so hygiene settings and thresholds are set repo-wide.
2. **Module mocks start from the real module.** Shared factories in `packages/api-core/src/testing/` are imported through their own package entry, `@pipeline-builder/api-core/testing`, which a suite's own `api-core` mock does not intercept, so a factory can read the real module without recursing into its own mock.
3. **Workspace packages are replaced wholesale via a generated manifest.** Every package's `post-compile` emits `lib/testing/exports.json`; `stubModule` returns every export in it — your overrides as given, everything else a *loud* stub that names itself when touched.
4. **Gates are exercised, not stubbed.** Suites express authority in the request fixture. `withController`, `handleControllerError` and each route's `errorMap` are production logic that ~15 suites assert on directly.
5. **Parity checks close the gap between a tag and a behaviour.** Four suites prove gates refuse unqualified callers, that the hand-written permission contract matches the generated route tables, that audited actions are referenced, and that every mapped UI control really disappears without its permission.
6. **`test` spawns `typecheck:tests` first**, so a test type error fails the build before a single test runs.
7. **The frontend's `test` ends with `knip`** (config: `frontend/knip.jsonc`), so an unused file, export, type or dependency fails the build. Delete the dead code; when knip cannot see a real use (a string-referenced module, a binary run only from a projen task), add the entry point or ignore to the config with the reason beside it.

## Running the tests

1. **Run the real gate.** `nx run-many -t build --all` is what CI runs (on a pull request or push, `nx affected -t build` against the diff base; the full run when there is none). `-t test` alone skips both typecheck and eslint, so a green `test` can hide a broken build.
2. **Run one project's tests:** `pnpm --filter <project> test`. This spawns `typecheck:tests` first.
3. **Enable the MongoDB integration suites** when you need them:

   ```bash
   RUN_MONGO_INTEGRATION=1 pnpm --filter <project> test
   ```

   Locally they skip without it. On the GitHub Actions runner they **fail** rather than skip if it is missing.
4. **Lint by hand** with the flat-config escape hatch, because ESLint 9 defaults to flat config while each project uses its own `.eslintrc.json`:

   ```bash
   ESLINT_USE_FLAT_CONFIG=false npx eslint --ext .ts,.tsx src test
   ```

   Bare `npx eslint` fails with "couldn't find an eslint.config.js" — that is the invocation, not the tooling.
5. **Autofix locally, never in CI.** The `eslint` task only checks; it never passes `--fix`, so CI fails on a lint error instead of silently rewriting the file. Use the per-project task: `pnpm --filter <project> lint:fix`, or `npx projen lint:fix` inside the project.
6. **Refresh snapshots deliberately.** `test` runs `jest --ci`, so a stale snapshot fails. Update with `test:update`.
7. **Browser tests run apart from the gate.** `pnpm --filter frontend test:e2e` runs Playwright (`frontend/playwright.config.ts`, specs in `frontend/e2e/`) against `next dev` on `E2E_PORT` (default 3311), or against `E2E_BASE_URL` when set, with every `/api/**` request answered by the stubs in `e2e/support/backend.ts`. It has two projects: `chromium` (journeys and axe scans) and `screenshots` (`screenshots.spec.ts`, visual baselines rendered on Linux only). Run or rewrite the baselines inside the Playwright Docker image with `pnpm --filter frontend test:e2e:screenshots` (add `--update-snapshots`). `test:lighthouse` runs Lighthouse CI over a production build. CI runs each as its own job in `.github/workflows/test.yml` (`frontend e2e`, sharded in two, and `frontend lighthouse`), not as part of `build`.

## Module mocks: always spread the real module

`jest.unstable_mockModule(spec, factory)` replaces the **entire** namespace. A factory returning a bare object literal therefore silently turns every export it forgot into `undefined` — and the failure surfaces later, in an unrelated change, as `does not provide an export named X` at link time.

This is not hypothetical. It has broken the build repeatedly:

| Module | What happened |
|---|---|
| `drizzle-orm` | 18 suites hand-listed operators; `desc` was in 6 and missing from 12. Production code reached for `desc` and twelve suites failed to load. |
| `@pipeline-builder/api-core` | 12 forked `mock-api-core.ts` files, 23–61 keys each, against a barrel exporting ~357 symbols. |
| `@pipeline-builder/api-server` | Billing suites mocked it with a literal holding only `withRoute`. The day `billing-helpers.ts` added `import { incCounter }`, four suites failed to load. |

**The rule:** start from the real module, overlay only what you assert on.

```ts
jest.unstable_mockModule('drizzle-orm', () => drizzleMock({
  eq: (col, val) => ({ _kind: 'eq', col, val }),   // only what this suite inspects
}));
```

`no-restricted-syntax` in `.projenrc.ts` **fails the build** on an inline object literal factory — `() => ({ … })` or `() => { …; return { … }; }` — for `drizzle-orm` or **any** `@pipeline-builder/*` package. It runs through the projen `eslint` task, which the `build` target spawns, so CI enforces it.

### Replacing a workspace package wholesale: `stubModule`

`@pipeline-builder/api-server`, `pipeline-data`, `pipeline-core` and `ai-core` are the framework/DB boundary a unit test legitimately replaces **wholesale** — spreading the real module drags in the Express and Postgres wiring the suite exists to avoid. Those suites use `stubModule` instead of a literal:

```ts
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler) => handler,   // only what this suite needs
}));
```

Every workspace package's `post-compile` runs `scripts/emit-export-manifest.mjs`, which reads the built declarations and writes `lib/testing/exports.json` — the runtime export names of each entry point (`.`, `./cdk`, …) with a kind (`function` / `class` / `value`). `stubModule(specifier, overrides)` returns **every** export in that manifest: the overrides as given, everything else as a *loud* stub — a function/class that throws when called or constructed, an object that throws when a property is read — naming the export and the module.

So:

- a new export on the real barrel can never again fail a suite at link time with `does not provide an export named X`;
- code under test reaching for something the suite did not provide fails with a message saying exactly what to override, instead of `undefined is not a function` three frames later;
- an override the real module does not export (a typo, or a name since removed) throws when the mock is built — the suite cannot lie about the module's shape.

The manifest is regenerated on every compile, so it cannot drift from `lib/`. A suite that reads a stale manifest fails with "build '<pkg>' first".

`api/billing` cannot spread `src/helpers/billing-helpers.js` at all — the full rationale is in `api/billing/test/helpers/mock-api-core.ts`. Short version: that module validates config at import, so `requireActual` only works inside a window between the suite's `config.js` mock and its `await import(SUT)`, and several suites have no such window. Fixing it properly means changing production source.

## The shared mock factories

They live in `packages/api-core/src/testing/` and are imported through their **own package entry** (`@pipeline-builder/api-core/testing`, never re-exported from the production barrel and excluded from the packed package), which a suite's `@pipeline-builder/api-core` module mock does *not* intercept — so a factory can read the real module without recursing into its own mock:

```ts
import { drizzleMock } from '@pipeline-builder/api-core/testing';
```

| Factory | Use |
|---|---|
| `mock-drizzle.ts` → `drizzleMock(overrides)` | Every `drizzle-orm` mock. |
| `mock-api-core.ts` → `baseApiCoreMock` / `primitiveApiCoreMock`, plus shared defaults, error classes and gate helpers | Backs each project's `test/helpers/mock-api-core.ts`. |
| `tier-mock.ts` | Complete `PLAN_TIERS` / tier lists sourced from the real `VALID_TIERS`. |
| `stub-module.ts` → `stubModule(specifier, overrides)` | Every other `@pipeline-builder/*` mock (see above). |
| `any-fn.ts` → `type AnyFn` | `jest.fn<AnyFn>()` for a collaborator stub whose signature the suite does not care about. |
| `audit-binding.ts` → `bindTestAuditService(serviceName?, spy?)` / `unbindTestAuditService()` | Bind a service identity for api-core's `recordAudit` in a suite that runs the REAL api-core (the real `recordAudit` throws "audit not initialised" until `wireServiceSecurity` binds a service at boot). Returns a spy called with each recorded event. A suite that mocks api-core instead passes `apiCoreMock({ recordAudit: spy })` — the shared default is an inert `jest.fn()`. |
| `route-handler.ts` → `handlerGetter(router)` / `routeHandler(router, method, path)` | Pull one route's terminal handler out of a mocked Express router, to call it with your own `req`/`res`. |
| `route-coverage.ts` → `findRouteCoverageViolations` / `findQuotaCoverageViolations` | Each service's route-coverage test: every write route carries a permission gate and an `audited()` action. |
| `internal-contracts.ts` → `findContractMountViolations` / `roundTripContractSample` | Contract tests for internal endpoint contracts: mounted at the contract's method + path with exactly its callers. |
| `user-tokens.ts` / `service-tokens.ts` → `installTestJwks`, `signTestUserToken`, `installTestServiceKeys` | The real ES256 user-token chain (keypair, `kid`, JWKS) and the per-service internal-token chain in its deployed shape. |

A project's `test/helpers/mock-api-core.ts` is a thin wrapper holding only its own defaults:

```ts
const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;

export function apiCoreMock(overrides: Record<string, unknown> = {}) {
  return baseApiCoreMock(actualApiCore, { ...projectDefaults(), ...overrides });
}
```

**`requireActual` is resolved in the project helper, not inside the factory, and that placement is load-bearing.** `requireActual` on an ESM barrel only succeeds when nothing else is mid-`import()` of it. The project helper is a static import of the test file, evaluated before any `await import(SUT)` — the one point where that reliably holds. Resolving it inside the shared factory races the loader in some suites (`Cannot require() ES Module … currently being loaded by a concurrent import()`); resolving it lazily breaks suites that mock a node builtin such as `https`, because the real barrel then links against the suite's partial stub.

> jest 30 has **no `jest.importActual`** — only `requireActual`.

## Authorization gates run for real

Platform controller suites mock `helpers/controller-helper.js` through `platform/test/helpers/controller-helper-mock.ts`, which returns the **real module with nothing faked**.

Before this, ~50 suites replaced it with a two-function stub. That disabled nine tenancy/authz gates (`requireAuth`, `requireSystemAdmin`, `requireOrgMembership`, `requireAuthContext`, `requireAdminContext`, `requireMemberManagementScope`, `canAdministerOrg`, `canManageOrgScope`, `canAccessOrg`) in exactly the suites that looked like they tested them. Restoring them turned up **11 suites covering admin-gated endpoints that never once constructed an authorized caller** — the gate coverage they appeared to provide was zero.

**Express authority in the request fixture, never by stubbing a gate:**

| Gate | What the fixture needs |
|---|---|
| `requireAuth`, `requireAuthUserId` | `req.user` (with `sub`), else 401 |
| `requireSystemAdmin` | `user.isSuperAdmin === true` |
| `isOrgAdmin` | `user.role` of `'admin'`/`'owner'`, not a sysadmin, not the system org |
| `requireOrgMembership`, `requireAuthContext` | `user.organizationId` |
| `requireAdminContext` | sysadmin **or** org admin |
| `requireMemberManagementScope` | sysadmin → fleet-wide; else `user.organizationId` |
| `canAdministerOrg` | sysadmin, **or** org admin of that exact org, **or** admin of an ancestor |
| `canManageOrgScope` | sysadmin, **or** same org, **or** descendant — **no role check** (delegated permissions are honoured) |
| `canAccessOrg` | sysadmin, **or** same org, **or** org admin of an ancestor |

`withController` is **not** faked either: it plus `handleControllerError` and the route's `errorMap` are production logic, and ~15 suites assert exactly that mapping (`OIDC_NOT_ENTITLED` → 403, `USER_OWNER_HAS_ORGS` → 400, …). A suite that genuinely needs to observe a raw throw opts in:

```ts
controllerHelperMock({ withController: rawThrowController })
```

**Every suite covering a gated endpoint carries at least one negative case** — an unauthorized caller gets 401/403 and the service/DB is never touched. A gate with only happy-path coverage is a gate nobody has tested.

## Coverage thresholds

`coverageThreshold` is set per project in `.projenrc.ts` and pinned at the **current measured value rounded down to a whole percent**. It is a **ratchet**: it exists to stop coverage sliding, not to hit a number. Raise it when you raise coverage; never lower it to make a red build green — find what stopped being covered.

Security-critical and money-path files carry per-path thresholds, mostly 95% (a few branch floors sit at 90–94%):

- `packages/api-core/src/utils/audit.ts`
- `platform/src/services/scim-*.ts` (each file on its own), `mfa-recovery.ts`, `api-key-service.ts`
- `platform/src/controllers/token-exchange.ts`
- `api/billing/src/helpers/{stripe-invoice-handlers,billing-ledger,stripe-reversals,promotion-engine,signup-promotions}.ts`
- `api/billing/src/routes/{stripe-webhook,discounts,billing-summary}.ts`
- `api/image-registry/src/routes/token.ts`
- `api/plugin/src/services/ecosystem/{submission-moderation,platform-reads}.ts`, `api/plugin/src/queue/submission-build-queue.ts`

## When integration tests run

Suites named `*.integration.test.ts` need a real MongoDB (`mongodb-memory-server`) and are gated on `RUN_MONGO_INTEGRATION`.

- **Locally:** skipped unless you set `RUN_MONGO_INTEGRATION=1`.
- **In CI:** `.github/workflows/test.yml` (and `release.yml`) set it, and the suites **fail** rather than skip if it is missing on the GitHub Actions runner. The gate (`test/helpers/integration-gate.ts`) keys on `GITHUB_ACTIONS`, which the runner sets itself, not on the generic `CI` that local tooling often exports. A gated suite that quietly degrades to "green and empty" is worse than no suite at all — that is the failure mode this guard exists to prevent.

## Deploy contracts

Tests that read the `deploy/` tree — manifests, docker-compose, the generated `.env.example` files, shell tooling, observability configs, CI workflows — live in their own project, [`test/deploy-contracts`](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/test/deploy-contracts), not in a service.

Its Nx inputs include `deploy/**`, so a manifest-only change runs them; the `deploy contracts` CI job also renders every k8s target, checks the generated files and validates the observability configs. A test that needs service code (e.g. platform's per-org namespace renderer against the templates) stays in that service and lists the deploy files it reads in `REPO_FIXTURE_INPUTS` (`.projenrc.ts`).

## The permission contract

`frontend/src/generated/route-table/<service>.json` is **generated** from the routes. That makes permission *weakening* invisible: relax a route's gate and the table regenerates to match, so the diff looks like the change was intended.

`docs/permission-contract.md` is the human-maintained counterpart. It records the permission each sensitive route requires, and a test compares it against the generated table. Weakening a gate therefore fails the build until a human edits the contract **in the same commit** — which is the point: the contract edit is the reviewable artifact.

**Review rule:** a diff touching `docs/permission-contract.md` is a permission change. Review it as a security change, and ask what a caller can now reach that they could not before.

## Parity mechanisms

Four checks exist because a *tag* is not a *behaviour*. Each states plainly what it proves — so a green run buys you exactly the confidence it claims, and you know where to look for the rest.

| Check | Proves | Does **not** prove |
|---|---|---|
| `packages/api-core/test/gate-denial.test.ts` | Each tagged gate (`requirePermission`, `requireAllPermissions`, `requirePermissionOrService`, `requireSystemAdmin`, `requireServicePrincipal`, `requireInternalService`, `requireFeature`) really refuses an unqualified caller and never calls `next`, and its advertised metadata matches the gate built | That any particular route mounts it |
| `frontend/test/permission-contract.test.ts` | The hand-written contract and the generated route tables agree on every gated route's full authorization posture | — |
| `frontend/test/audit-action-parity.test.ts` | Every `audited('x')` action is referenced by its service somewhere other than the declaration — catching typos and orphaned declarations | That the emitting path is *reachable from that route*, or runs |
| `frontend/test/route-permissions.test.tsx` | Every mapped UI control really disappears for a viewer without its permission (it is **rendered twice**), and every write route in every service is either mapped to such a control or categorized | That a control's click reaches the route it is mapped to — the mapping is hand-written |

The audit check is deliberately a cheap ratchet. Proving actual emission means driving every audited route (several hundred) with authorized fixtures and asserting on the audit sink; that is a much larger piece of work and is **not** done. Do not read a green run as audit-emission coverage.

### UI gate ↔ API gate parity

`frontend/test/route-permissions.test.tsx` is the control-side guard, and it works in three halves.

#### 1. Each mapped control is rendered, not grepped

Every row in `CONTROLS` carries a `behaviour` block, and the suite renders the owning page twice — once for a viewer holding the permission, once without — asserting the control is there and then gone. The check used to be `expect(source).toContain("can('x')")`, which is text in a file: it passed on a `can('x')` left in a comment or a tooltip after the JSX around it had been deleted.

**Every mapped control is covered this way** (the suite asserts `CONTROLS` holds more than 50 rows) — pages, plus the components that own a control no page can reach (such as the sidebar, the team settings drawer, the plugin create modal, the per-pipeline scorecard card and the team usage card). The two renders are the point: a row that cannot show the control disappearing is a row that proves nothing.

The harness is uniform so a row stays a few lines of data. One set of module mocks supplies the page shell (`useAuthGuard`, `useAuth`, `useFeatures`, `useOrgHierarchy`, `next/router`, `next/dynamic`, `framer-motion`) plus a permissive `@/lib/api` proxy whose answers come from `API_DEFAULTS` overlaid with the row's own `api` payloads. A row adds only what its surface needs:

| Field | Meaning |
|---|---|
| `mount` | The page, or the smallest component that owns the control. A component mount must say why in `renders`; without that note the default reading is "the page was rendered, so the page's mount-site gate ran". |
| `find` | How the control is located, by role and accessible name. |
| `absence` | `'removed'` (default) or `'disabled'`, for the surfaces that deliberately keep a control visible and inert so the reason can be shown. |
| `gatedOn` | The permission withheld in the second render; `'systemAdmin'` / `'admin'` for a role gate (the page renders `AccessDenied`), or `'feature'` for a control whose only gate is an entitlement. |
| `reveal` | An interaction needed first (open a row menu, fill the field a submit waits on). It runs in **both** renders, so it cannot smuggle in the permission under test. |

One more thing the file does deliberately: a block of `jest.mock` stubs for leaf components no row asserts on (the log rows, the plan grid, the org-detail cards, the pipeline form-builder tabs). They carry no permission decision, so stubbing them changes nothing the suite claims — and it keeps the suite's footprint to the surfaces it actually exercises instead of every module a page transitively imports. The frontend's coverage floor is measured over the files tests load, so a breadth test that drags in ~6,000 statements of untouched editors would push the global percentage down without anyone having covered less.

#### 2. Every write route is accounted for

The rule covers every write route, not only those carrying a feature / step-up / scope / assurance gate: every write route in every service's generated route table (the suite asserts there are more than 250) must be either mapped to a control or given a `ROUTE_DISPOSITIONS` entry — a named category plus the caller that was actually looked up. The categories are `machine-only`, `machine-credential`, `external-callback`, `pre-session`, `session-plumbing`, `own-account`, `step-up-resume`, `sysadmin-console`, `same-control`, `server-supplied-url` (a control fetches a URL the API handed it, so the path never appears as a literal in the client) and `no-ui`.

Four rules keep the registry from becoming a rubber stamp:

- a `same-control` or `server-supplied-url` entry must name a `CONTROLS` row that really exists (so leaning on another control's gate means leaning on a gate this file proves), and a `server-supplied-url` entry must also name the response field carrying the URL and the component that fetches it;
- a `machine-only` entry is checked against the route table's own `internalCallers` / `servicePrincipal`;
- a `no-ui` entry is checked against the **api client**: the suite indexes every `/api/...` endpoint in `src/lib/api/domains/*.ts` and `src/lib/api/core.ts` (applying the three nginx rewrites that are not a bare prefix strip) and fails if a method for the route exists, because that is exactly what makes "no UI reaches this" false;
- and the reverse — a category that NAMES a surface (`sysadmin-console`, `same-control`, `own-account`, `session-plumbing`, `step-up-resume`, `pre-session`) must have a client method, because a control that cannot call the route cannot exist.

Reasons are required to be long enough to name a file or a caller, so "N/A" cannot pass.

#### 3. Every authenticated read is reachable

The two rules above cover writes and the reads that carry a feature / step-up / scope / assurance gate, which left the plain authenticated GETs (more than 150, asserted) unchecked — the half the surveys kept finding holes in. Mapping each to a control is not honest work (a read is not a button, it is whatever a page fetches on mount), so the rule is mechanical instead: every authenticated read must have an api-client method, or a disposition naming the machine surface that drives it.

What that deliberately does NOT cover is gate parity on reads — a read is gated by the PAGE (`src/lib/page-access.ts`) and a page pulls from many services, so there is no single control to compare against — and which page issues a given read. Unauthenticated reads (`/health`, `/metrics`, `/ready`, `/warmup`, `/config`, JWKS, the registry `/token`) are excluded: they carry nothing to be in parity with.

### Write routes with no UI caller

Found by looking, and recorded as `no-ui` dispositions. None is reachable from the dashboard:

| Route | What drives it |
|---|---|
| `platform POST /auth/device/code`, `POST /auth/device/token` | The CLI's device-authorization grant. The dashboard drives only the human half (`/auth/device/authorize`, approve, deny). |
| `platform POST /auth/token/exchange` | Service-account token exchange. |
| `platform POST /auth/key/rotate`, `POST /auth/key/revoke` | Unattended service-account key self-rotation/revocation — the audit-event text says explicitly that no person is present. |
| `compliance POST /compliance/validate/pipeline`, `POST /compliance/validate/plugin` | The enforcing (non dry-run) validation — service-principal only, called by api/plugin and api/pipeline while they create or update the entity. The client layer only has the `/dry-run` variants. |
| `plugin POST /plugins/runtime-check` | `pipeline-manager plugin verify`, the report-only run-time grade of a pipeline's plugin images. |
| `pipeline POST /pipelines/:id/security-reports` | A pipeline run uploading its scanner report (`pipeline-manager security-report upload`, or a plugin step). |
| `pipeline POST /pipelines/runners` | `pipeline-manager infra setup-account`, registering a pending connector before it deploys the connector stack. |
| `ask-agent POST /ask-agent`, `POST /ask-agent/stream` | API / CLI answer endpoints; the dashboard's Ask panel drives only `/ask-agent/agent/stream`. |

The table is not exhaustive; `ROUTE_DISPOSITIONS` is the full list. `plugin POST /plugins/lookup` is `same-control` — the pipeline editor previews a step's plugin resolution through it (`PluginResolutionWarnings.tsx`), behind the plugin list's `plugins:read` gate.

`quota DELETE /quotas/:orgId` was on this list; it is gone — the org-purge cascade drops the quota document through the platform-only internal contract `POST /quotas/internal/orgs/:orgId/purge`, and no user route can.

`platform POST /organization/names` was on this list; it is now `machine-only` — the service-principal gate moved from the controller onto the route, so the route table advertises it and the machine-only assertion can check it.

### Read routes with no UI caller

The same treatment for reads. Each was looked up, and each is a peer-service or CLI surface:

| Route | What drives it |
|---|---|
| `pipeline GET /pipelines/find`, `plugin GET /plugins/find` | Exact-match lookup by project/name, documented in `docs/api-reference.md` as a curl/CLI surface. The dashboard filters the list endpoints instead. |
| `compliance GET /compliance/rules/:id`, `GET /compliance/policies/:id` | Read-one-by-id for API / CLI callers; the dashboard's list response already carries the whole row. |
| `compliance GET /compliance/internal/entitlements/:orgId` | The billing↔compliance entitlement sync leg, gated with `requireBillingService`. |
| `billing GET /billing/subscriptions/by-org/:orgId/billable` | Pre-flight for nesting a root under another org (`platform/src/services/org-hierarchy-service.ts`). |
| `quota GET /quotas/:orgId/:quotaType` | Single-dimension status read by `packages/api-core/src/services/quota.ts`. |
| `platform GET /organization/:id/descendants`, `GET /organization/:id/members/:userId/exists`, `GET /organization/:id/parent` | Org-hierarchy reads for peer services (`packages/api-core/src/helpers/org-hierarchy-http.ts`, `api/compliance/src/helpers/org-hierarchy-client.ts`). The dashboard had a `getOrganizationDescendants` client method with zero callers; it was deleted rather than left looking like a product capability. |

### Known UI ↔ route gate mismatches

`KNOWN_UI_GATE_MISMATCHES` pins the routes whose control checks a *different* gate from the one the route enforces. It is a findings list, not an allowlist: the count is asserted, so a new mismatch fails the build, and fixing one fails until the entry is removed.

The costly direction is **LOOSER** — a control shown to someone the API will refuse. None is pinned today: "Cancel scan" in `ScanDetail` honours its `readOnly` prop, the message thread's edit / reply / attach controls follow `messages:write`, and an Ask plugin proposal's **Create plugin** asks for `plugins:write`.

The list holds one entry, and it is DIFFERENT rather than looser: `POST /pipeline-templates/:id/instantiate` is gated on `pipelines:write` in the UI ("Use template") while the route requires `templates:read` — accepted, because instantiating only renders props for a create that needs `pipelines:write` anyway. Each entry must say LOOSER, STRICTER, DIFFERENT or MIXED in its reason.

## Tests are type-checked

ts-jest runs transpile-only (`isolatedModules`) and `compile` covers `src/` only, so for a long time nothing type-checked `test/` — 3,800 errors accumulated, among them suites calling functions with signatures that no longer existed and fixtures missing fields the schema had since grown.

Every project now has a `typecheck:tests` task (`tsc --noEmit -p test/tsconfig.json`) that `test` spawns first, so `build` fails on **any** test type error. It is zero, not a ratchet.

What that asks of a suite:

- Import the jest globals: `import { jest, describe, it, expect } from '@jest/globals'`.
- Type mocks. A bare `jest.fn()` is `Mock<UnknownFunction>`, whose `mockResolvedValue` takes `never`. Use the real signature (`jest.fn<typeof realFn>()`) when it matters, `jest.fn<AnyFn>()` when it doesn't.
- A mock asserted with arguments must accept them: `jest.fn(() => x)` then `toHaveBeenCalledWith(a)` does not type-check — write `jest.fn((_a: unknown) => x)`.
- Hooks return nothing: `beforeEach(() => { jest.clearAllMocks(); })`, not `beforeEach(() => jest.clearAllMocks())` (which returns the `Jest` object).

## Mock hygiene

Set repo-wide via projen, so they apply to every project:

- **`clearMocks: true`** — call history reset between tests.
- **`restoreMocks: true`** — a `jest.spyOn(...).mockImplementation(...)` is undone after each test, so a spy cannot leak into the next test or the next file.
- **`jest-env-guard.js`** (a `setupFilesAfterEnv` entry) snapshots `process.env` as each file starts and restores it when the file ends. A jest worker runs many files in one process and `process.env` is process-global — the one piece of state jest cannot reset for us. Without this, a suite that sets an env var changes how a later file behaves, and suites pass or fail on the file order jest happened to pick. A suite needing per-*test* isolation still saves and restores in its own `beforeEach`/`afterEach`.

## Traps worth knowing

Each of these cost someone real debugging time.

**`undefined` is not "anonymous".** A fixture helper shaped `req(body, user = SOME_ADMIN)` given an explicit `undefined` silently re-triggers the default and runs as the admin. The test then sails past the gate and dies on some unprimed mock — surfacing as a **500**, which reads like an error-map bug. Pass `null` for an anonymous caller.

**Any `org-hierarchy.js` mock must export `isAncestorOrg`.** `canAdministerOrg`, `canManageOrgScope` and `canAccessOrg` lazily `await import('./org-hierarchy.js')` **only on the cross-org branch**. A mock that provides some other export but omits `isAncestorOrg` yields **500 instead of 403 on cross-org cases**, while same-org and sysadmin cases pass — because those short-circuit before the import.

**Leaving `org-hierarchy.js` unmocked** sends cross-org fixtures at real Mongoose: ~3 s, then a 500.

**Mock registration order is load order.** `jest.requireActual` on a local module pulls that module's whole graph *now*. If it validates config at import, register the `config.js` mock **before** the `requireActual`.

**A spy that reads the value it is about to fake.** `jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60 * 1000)` in a `beforeEach` only advances the clock because the *previous* test's spy was still installed when `Date.now()` was read. Under `restoreMocks` it reads the real clock every time and the fake clock freezes. Hold the fake value in a variable and advance it explicitly.

## Manual passkey checks on an iPhone or iPad

The automated suites drive passkeys through Chromium's virtual authenticator
(`frontend/e2e/passkey-signin.spec.ts`). That authenticator is not Safari, and
iOS Safari is where the passkey failures have come from — the sign-in page's,
and an iPad whose **Create passkey** spun forever. Neither Safari's rule that a
passkey request must come straight from the tap nor its handling of a request
left open can be reproduced there, so run these checks by hand on an iPhone or
iPad in Safari before shipping a change to `frontend/src/lib/passkeys.ts`, the
sign-in card, the passkey settings panel, the step-up dialog, or the WebAuthn
settings. Use
a deployment whose Prometheus you can query. Each step lists the
`client_passkey_ceremonies_total{mode,outcome,browser="safari"}` series that
should move (query `increase(...[10m])`; the page batches its reports for about
a second).

1. **Setup.** Sign in with a password, open **Settings → Security**, and add a
   passkey (iCloud Keychain). Expect `register:started` and
   `register:succeeded`. Sign out.
2. **Autofill sign-in.** Load the sign-in page and tap the email field. Your
   passkey is offered above the keyboard. Pick it and approve with Face ID; you
   land on the dashboard. Expect `autofill:started` and `autofill:succeeded`.
3. **Button sign-in.** Sign out and load the sign-in page. Tap **Sign in with a
   passkey**. The passkey sheet opens at once, with no pause or spinner first.
   Approve it; you are signed in. Expect `autofill:aborted_superseded`,
   `button:started` and `button:succeeded`, and no `settle_cap`.
4. **Dismissing the sheet.** Tap the button and close the sheet. The card says
   "No passkey was used. Try again, or sign in with your password." with a
   **Passkey troubleshooting** link that opens the help in place. Tapping the
   email field offers the passkey again (autofill was re-armed). Expect
   `button:not_allowed`.
5. **Cancel.** Tap the button and, while *Waiting for your passkey…* shows,
   tap **Cancel**. The wait ends with no error and focus returns to the passkey
   button. Expect `button:cancelled_by_user`.
6. **Timeout.** Tap the button and leave the sheet open untouched for longer
   than `WEBAUTHN_LOGIN_BUTTON_TTL_MS` (5 min by default; lower it on a test
   deployment). The card says "Passkey sign-in timed out — try again." Expect
   `button:timed_out`.
7. **Another device (QR).** On a second iPhone or a Mac, tap the button and
   choose the option to use another device. Scan the QR code with the iPhone
   that holds the passkey and approve. You are signed in on the first device.
   Expect `button:succeeded` with that device's `browser` label.
8. **Security key.** With a USB-C or NFC security key that has no PIN, tap the
   button and use the key. The card says "This security key needs a PIN set up
   to sign in." if Safari reports the reason; Safari may instead ask for a PIN
   itself or say "No passkey was used". Set a PIN and try again; you are signed
   in. Expect `button:not_allowed` or `button:error` for the first attempt and
   `button:succeeded` for the second.
9. **Back and forward.** Load the sign-in page, go to another site, wait more
   than 90 seconds, then come back with the back button. Tap the button: the
   sheet opens at once (the stale pre-fetched challenge was replaced when the
   page came back). Expect `button:succeeded`, and no `timed_out` or `error`.
10. **Enrolment opens at once.** On an iPad, sign in, open **Settings →
    Security**, name a passkey and press **Add passkey**. Confirm it's you with
    a password, then press **Create passkey**: the passkey sheet opens at once.
    Approve it. Expect `register:started` and `register:succeeded`, and no
    `retry_tap`.
11. **Enrolment Cancel.** Repeat, and while **Create passkey** spins, press
    **Cancel**: the spinner stops with no error, and **Create passkey** is
    offered again (briefly busy while the prompt closes). Press it: the sheet
    opens. Expect `register:cancelled_by_user`, then `register:started`. Left
    spinning for ten seconds, the panel says "No prompt from your device?".
12. **Step-up with a passkey.** Start any step-up-gated action (for example
    removing a passkey) and press **Use a passkey**: the sheet opens at once,
    with no pause first. Expect `stepup:started` and `stepup:succeeded`.
13. **Nothing failing.** Afterwards,
    `sum by (mode, outcome) (increase(client_passkey_ceremonies_total{browser="safari"}[1h]))`
    shows no `not_allowed_fast`, `settle_cap`, `retry_tap` or `timed_out`
    except where a step above caused them, and neither `PasskeySignInsFailing`
    nor `PasskeyPromptsFailing` is firing.

## Related

- [Permission Contract](permission-contract.md) — the hand-maintained contract the parity test compares against
- [Permissions](permissions.md) — the gates the fixtures have to satisfy
- [Developer Guide](developer-guide.md) — building and running the repo
