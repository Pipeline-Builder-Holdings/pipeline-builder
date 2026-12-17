// GENERATED FROM docs/quotas.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 8d61bc1f23380fa503d6d37cde9fab6681ce19dfe8abd7f560e355d9d11af476
// SPDX-License-Identifier: Apache-2.0
import { Gauge } from 'lucide-react';
import type { HelpTopic } from '../types';

export const quotasTopic: HelpTopic = {
  "icon": Gauge,
  "id": "quotas",
  "title": "Quotas & Usage",
  "description": "What is metered and checked, apiCalls vs automationCalls, limits, warnings, the usage breakdown and what a quota error tells you",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "How every service meters and enforces the per-period call budgets — apiCalls for people, automationCalls for automation — which routes count, which deliberately don't, and what a client sees when a budget runs out."
        }
      ],
      "anchor": "api-quotas"
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Every authenticated user route meters and checks apiCalls. One successful (2xx) call costs one; a call made when the budget is spent is refused with 429 QUOTA_EXCEEDED before it does any work.",
            "Automation spends its own budget. A request made with an org service-account key or a personal access key is counted against automationCalls instead of apiCalls — never both — so a fleet of pipelines or CI scripts can't lock people out of the console. Its cap is soft for a grace band (10% by default) before the 429.",
            "Service-to-service traffic is free, and so is a forwarded hop. A peer service calling another is never metered and never refused; nor is a user token an internal service forwards on the user's behalf (the Ask agent's tools, pipeline's placeholder-plugin confirm) — the user's original call already paid.",
            "Cheap on the hot path. Checks are cached per pod for a few seconds and time out fast (fail open); increments are summed per pod and sent once a second; the usage ledger stores hourly buckets, not one row per call.",
            "The console doesn't spend your budget by itself. A short, fixed list of polling reads (session bootstrap, the unread badge, SSE tickets…) is exempt — see Exempt routes.",
            "Machine ingest is metered, never refused. CI telemetry and incident webhooks count toward automationCalls but are never dropped for quota.",
            "AI calls are charged only on the Platform model. A call served by the org's own provider key or the caller's request key (BYOK) spends no aiCalls — it is still recorded, with its model and tokens. See AI calls.",
            "Registry storage is the one quota that does not reset. It is a level, not a per-period allowance: it stays used until you free space or add capacity, and at the cap docker push is refused while existing images stay pullable. Usage counts each distinct image layer once, so publishing another version of a plugin costs little. See Registry storage.",
            "Coverage is enforced by a test, not a convention. Each service's route-coverage test fails on an unmetered or unchecked user route, and on any route metered twice."
          ]
        }
      ],
      "anchor": "highlights"
    },
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "The quota service holds one counter per org per quota type per period (QUOTA_RESET_DAYS, 3 days by default), pooled at the account root for accounts with teams. Tier baselines and add-on bundles set the limits. This page covers the two call budgets and registry storage; the count quotas (pipelines, plugins, dashboards, …) are reserved atomically by the route that creates the thing and are described with their features."
        },
        {
          "type": "table",
          "headers": [
            "Budget",
            "Spent by",
            "Raised by"
          ],
          "rows": [
            [
              "apiCalls",
              "People — browser sessions",
              "Tier, API call packs, Member Seat"
            ],
            [
              "automationCalls",
              "Non-interactive credentials — org service accounts (pb_sa_…: self-mutating pipelines, registration, reporting ingest, registry push) and personal access keys (pb_pat_…, and any token minted while holding one)",
              "Tier (sized for automation), Automation Packs"
            ],
            [
              "aiCalls",
              "Any AI generation or Ask request — in addition to the apiCalls/automationCalls the call itself costs",
              "Tier, AI call packs, Member Seat"
            ],
            [
              "storageBytes",
              "Registry bytes your plugin images occupy — a level, not a per-period rate",
              "Tier, Storage Packs"
            ]
          ]
        }
      ],
      "anchor": "overview"
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "text",
          "content": "Where it is mounted"
        },
        {
          "type": "text",
          "content": "Each service mounts api-server's apiCallsQuota(quotaService) once per URL prefix, at the top of its app-routes.ts, ahead of every router under that prefix. It is two middlewares:"
        },
        {
          "type": "list",
          "items": [
            "The meter (meterQuotaOnSuccess) counts one unit on response finish, only for a 2xx, only for a verified caller, never for an idempotency-cache replay. Each unit carries attribution — principal, key, route pattern, pipeline — for the usage ledger.",
            "The check (checkQuota) is armed at the mount and run by requireAuth the moment it has verified the caller. Authentication is per route (a router mixes public, user and machine routes), so at mount time there is no verified org to check; checking an unverified one would leak a victim org's usage in the 429 body. A route that never authenticates never runs it."
          ]
        },
        {
          "type": "text",
          "content": "What is not counted"
        },
        {
          "type": "text",
          "content": "Both halves skip the same requests (api-core callQuotaExemption), so the gate never refuses a call the meter would not bill:"
        },
        {
          "type": "list",
          "items": [
            "Service principals — internal service-to-service calls.",
            "On-behalf hops. A service that forwards the user's own token to a peer (the Ask agent's tools; pipeline's confirm-placeholder-plugins → plugin) adds an X-PB-On-Behalf header: a token signed with the calling service's key, typed so it can never be used as a bearer, bound to that user and org, valid 120 s, and honoured only from ask-agent and pipeline. The peer skips the apiCalls meter and check for that request; tenancy, permissions and reservation quotas (a delegated generation still reserves its aiCalls) apply unchanged. A user who sets the header themselves gains nothing — it fails signature verification, is counted on quota_on_behalf_rejected_total, and the request is billed as usual. One Ask turn is therefore one apiCalls (plus its aiCalls), not one per tool call.",
            "Impersonation sessions. Vendor staff impersonating a user neither spend the tenant's call budget nor get refused by it — diagnosing an exhausted org must not be blocked by the exhaustion. The session is audited on its own trail.",
            "Not-modified and unfinished responses. A 304 from an ETag match is not a 2xx and is free. A response that never finishes — a client that aborts a stream, a dropped socket — never emits finish and is not counted.",
            "Idempotent retries. A retry of a completed Idempotency-Key mutation is answered from the replay cache: not metered, and not checked either (the check looks the key up first), so a client re-reading its own result is never 429'd."
          ]
        },
        {
          "type": "text",
          "content": "Hot-path cost: check cache, fast timeout, batched increments"
        },
        {
          "type": "list",
          "items": [
            "Check cache. Each pod reuses a check reading per (org, quota type): an allowed reading for QUOTA_CHECK_CACHE_TTL_MS (5 s), and only while the pod has passed fewer requests on it than the reading had headroom for; a denied reading until the period resets, capped at QUOTA_CHECK_DENIED_CACHE_MS (60 s) so an upgrade, a bundle or an operator reset is honoured within a minute. The trade is bounded staleness: a few requests per pod per TTL may pass after the counter fills. They are served, recorded as overshoot, and never counted past the cap.",
            "Fast timeout. A check read gets QUOTA_CHECK_TIMEOUT_MS (300 ms) and no retry, then fails open (counted on quota_fail_open_total, which alerts). storageBytes keeps the longer budget — it is a measured read behind the registry's fail-closed push gate.",
            "Batched increments. The meter does not call the quota service per request. Each pod sums units per (org, quota type, principal, key, route, pipeline) and every QUOTA_INCREMENT_FLUSH_MS (1 s) sends one metered increment per (org, quota type). The quota service applies it atomically against the (pooled) cap with partial admission: the counter moves by as much as fits and never past the cap; the remainder is recorded as overshoot. The counter can lag real usage by up to one flush interval. The buffer is bounded (QUOTA_INCREMENT_BUFFER_MAX groups — reaching it flushes early; only while a flush is in flight is a new group dropped, counted on quota_increment_dropped_total). A failed flush is counted on quota_increment_failures_total and not retried (it may have landed). Graceful shutdown flushes after the HTTP server drains. Reservations (aiCalls, pipelines, plugins, …) stay synchronous — they need the answer before the work runs.",
            "Refunds are retried once and never silent. When the work a reservation gated fails, the slot is given back with POST /quotas/:orgId/decrement. Each refund carries its own Idempotency-Key, so the client retries it once on no answer or a 5xx and the quota service replays the first answer to a retry whose original landed (one refund, never two). A refund that still fails is counted on quota_decrement_failures_total{reason,quotaType} (alert QuotaDecrementFailures); the slot then stays charged until the period resets."
          ]
        },
        {
          "type": "text",
          "content": "Automation calls"
        },
        {
          "type": "text",
          "content": "automationCalls defaults are sized from an itemized count of what one pipeline run calls with its keys — 12 plugin lookups, 1 synth, 1 runtime check, 1 security-report upload, 1 registry register and ~12 reporting-ingest batches = 28 calls per run — at hourly runs for the 3-day period (2,016 per active pipeline), for 4 active pipelines per tier pipeline creation, plus the per-org ingest heartbeat (4,320 per period), with 25% headroom, rounded up to 10,000:"
        },
        {
          "type": "table",
          "headers": [
            "Tier",
            "Formula",
            "Default"
          ],
          "rows": [
            [
              "Developer",
              "(2×4×2,016 + 4,320) × 1.25",
              "30,000"
            ],
            [
              "Pro",
              "(5×4×2,016 + 4,320) × 1.25",
              "60,000"
            ],
            [
              "Team",
              "(10×4×2,016 + 4,320) × 1.25",
              "110,000"
            ],
            [
              "Business",
              "(20×4×2,016 + 4,320) × 1.25",
              "210,000"
            ],
            [
              "Enterprise",
              "(30×4×2,016 + 4,320) × 1.25",
              "310,000"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The cap is soft: at 100% the account gets the \"reached\" notice and automation keeps running up to QUOTA_AUTOMATION_GRACE_PCT (10%) over the limit; the 429 starts beyond that band. A self-mutating pipeline that hard-stopped at exactly 100% would stay stopped until the period reset — up to three days — so the band buys time to add an Automation Pack. The only other banded quota is registry storage (QUOTA_STORAGE_GRACE_PCT); every other quota stays hard."
        },
        {
          "type": "table",
          "headers": [
            "Service",
            "Prefixes covered"
          ],
          "rows": [
            [
              "platform",
              "/user, /users, /organization (incl. support contacts), /invitation, /audit"
            ],
            [
              "ask-agent",
              "/ask-agent (the draft-outcome ping is mounted outside it — see AI assistant usage report)"
            ],
            [
              "ops-center",
              "/observability (except the Alertmanager / PagerDuty machine webhooks, which carry no user, and the browser's /observability/client-vitals telemetry, mounted ahead of the prefix), /dashboards"
            ],
            [
              "pipeline",
              "/pipelines, /pipeline-templates"
            ],
            [
              "plugin",
              "every user prefix (plugins, installs, publisher, reviews, queue status, pipeline security, exposures, triage, runtime check, security notifications, kept setup images)"
            ],
            [
              "message",
              "/messages"
            ],
            [
              "compliance",
              "/compliance"
            ],
            [
              "reporting",
              "/reports/* user surfaces (settings, retention, deployments, stakeholder, stakeholder-preview, execution, plugins, security, insights, flow, benchmark, delivery, plus the ingest-health / incident admin reads)"
            ],
            [
              "image-registry",
              "/api/images, /api/admin (the registry superadmin surface is an authenticated call under an org, so it is metered)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Not metered: platform's /auth* (sign-in, refresh, MFA, OAuth, SSO, device flow — a locked-out org must still be able to sign in), /scim/v2 (directory sync has its own per-org bucket), /config, every /internal/* route, platform's system-org /organizations listing and vendor /admin surfaces, the registry's /token handshake (its quota is the storage push gate), unauthenticated public routes, the quota service itself (reading your quota is always free) and billing."
        },
        {
          "type": "text",
          "content": "Machine ingest: metered, never refused"
        },
        {
          "type": "text",
          "content": "POST /reports/events, POST /reports/ingest-health and the incident webhooks (POST /reports/incidents, …/alertmanager) carry the reporting:ingest scope. They meter (a service-account key spends automationCalls) but are not checked. Dropping CI telemetry or an incident because a budget ran out loses deploy and incident history that can't be re-sent, and corrupts DORA; overshooting a call budget is the lesser harm, and the meter still makes the volume visible and billable."
        },
        {
          "type": "text",
          "content": "Exempt routes"
        },
        {
          "type": "text",
          "content": "The console makes these calls on every page load or on a timer. Metering them would burn an idle tab's budget all day, and checking them would leave a quota-exhausted org unable to render the banner telling it so. The list lives in api-core (QUOTA_EXEMPT_ROUTES) and is read by the meter, the check and the route table alike:"
        },
        {
          "type": "table",
          "headers": [
            "Route",
            "Why it is free"
          ],
          "rows": [
            [
              "GET /user/profile",
              "Session bootstrap, every page load"
            ],
            [
              "GET /user/organizations",
              "The org switcher, every page load"
            ],
            [
              "GET /organization/:id/feature-entitlements",
              "Navigation gating, every page load"
            ],
            [
              "GET /organization/:id/seat-usage",
              "Billing/quota page read beside the (free) quota reads"
            ],
            [
              "GET /messages/unread/count",
              "Sidebar badge, polled every 30s when the live channel is down"
            ],
            [
              "POST /messages/notifications/ticket",
              "SSE ticket, re-minted on every reconnect"
            ],
            [
              "POST /reports/execution/stream/ticket",
              "SSE ticket, re-minted on every reconnect"
            ],
            [
              "GET /ask-agent/availability",
              "The Ask panel's availability probe, every drawer open; no model call (capped per user)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The quota banner's own poll (GET /quotas, every 60s) needs no entry: the quota service meters nothing."
        },
        {
          "type": "text",
          "content": "When a budget runs out"
        },
        {
          "type": "text",
          "content": "Every refusal — from the check or from a reservation — is the same response:"
        },
        {
          "type": "code",
          "content": "HTTP/1.1 429 Too Many Requests\nRetry-After: 172800\nX-Quota-Limit: 25000\nX-Quota-Used: 25000\nX-Quota-Remaining: 0\nX-Quota-Reset: 2026-11-05T00:00:00.000Z\n\n{ \"success\": false, \"statusCode\": 429, \"code\": \"QUOTA_EXCEEDED\", \"message\": \"…\",\n  \"details\": { \"quotaType\": \"apiCalls\", \"limit\": 25000, \"used\": 25000,\n               \"resetAt\": \"2026-11-05T00:00:00.000Z\", \"upgradeUrl\": \"/dashboard/usage?tab=billing\", \"quota\": { … } } }",
          "language": "http"
        },
        {
          "type": "text",
          "content": "Retry-After is the time to the period reset, not a back-off hint. A 429 without code: QUOTA_EXCEEDED is an ordinary rate limit. Two reservation answers differ: a reservation the quota service could not confirm is 503 SERVICE_UNAVAILABLE with Retry-After: 5 (the org is not over its limit, so it is never reported as a quota refusal), and an optional AI control answers with its own 429 code."
        },
        {
          "type": "list",
          "items": [
            "Dashboard: a global notice on every page names the quota and links to the upgrade page, whichever service refused.",
            "CLI (pipeline-manager): prints API call quota reached (25,000/25,000); resets 2026-11-05. Upgrade: https://<platform>/dashboard/usage?tab=billing and does not suggest retrying. A plain 429 keeps \"rate limit exceeded — wait a moment\". synth, deploy, plugin verify and security-report upload send X-Pipeline-Id, so the ledger attributes their calls to the pipeline."
          ]
        },
        {
          "type": "text",
          "content": "CPU credits"
        },
        {
          "type": "text",
          "content": "Every other budget on this page counts THINGS — pipelines, plugins, API calls. cpuCredits counts build compute: one credit is one vCPU-minute, and a plugin image build costs its wall-clock minutes multiplied by the vCPU its builder occupies, rounded up to the whole credit. At the shipped 1.5 vCPU that is 1.5 credits a minute, so a ten-minute build costs 15."
        },
        {
          "type": "text",
          "content": "The unit is deliberately abstract rather than \"build minutes\". The figures only work as minutes if you also know the vCPU behind them — \"11,250 build minutes\" reads as 187 hours when it buys about 125 — so the budget is denominated in the thing actually being rationed and the surfaces convert for you when they explain a cost."
        },
        {
          "type": "table",
          "headers": [
            "Tier",
            "CPU credits / month",
            "Roughly"
          ],
          "rows": [
            [
              "Developer",
              "4,500",
              "100 thirty-minute builds"
            ],
            [
              "Pro",
              "11,250",
              "250"
            ],
            [
              "Team",
              "22,500",
              "500"
            ],
            [
              "Business",
              "45,000",
              "1,000"
            ],
            [
              "Enterprise",
              "67,500",
              "1,500"
            ]
          ]
        },
        {
          "type": "text",
          "content": "A CPU Credits Pack adds 500 credits a month on any paid tier (not Developer) and stacks, up to 22 packs (with a volume discount from five packs). The plugins and pipelines packs carry credits of their own, sized so a pack that lets you build more plugins also pays for building them."
        },
        {
          "type": "text",
          "content": "The window is a month, not three days. Credits are the one budget on a 30-day period (QUOTA_CPU_CREDITS_PERIOD_DAYS) while everything else rolls on QUOTA_RESET_DAYS; a build budget that reset ten times a month would be ten separate small budgets, which is not what a monthly figure means. The Quotas page says \"monthly\" for this one and names the three-day window for the rest."
        },
        {
          "type": "text",
          "content": "Scope: plugin image builds only, today. Pipeline executions run in AWS CodeBuild and are not counted yet — their consumption is measured but charged to nothing. When it is charged, every tier is re-derived in the same release and the change is announced; the denominator changing silently is the one thing that would not be acceptable."
        },
        {
          "type": "text",
          "content": "What is charged, and what is not"
        },
        {
          "type": "list",
          "items": [
            "A failed build IS charged when the failure is yours — a broken Dockerfile,"
          ]
        },
        {
          "type": "text",
          "content": "a refused scan gate. It occupied the builder exactly as a success would."
        },
        {
          "type": "list",
          "items": [
            "A retry we caused is NOT charged. A retryable failure (a Redis blip, a"
          ]
        },
        {
          "type": "text",
          "content": "registry timeout) is the platform's, and charging it would bill you for our own retry. Without that distinction a job retried to exhaustion would charge once per attempt."
        },
        {
          "type": "list",
          "items": [
            "Sample-catalog and install-time builds are exempt, so a fresh install does"
          ]
        },
        {
          "type": "text",
          "content": "not spend your first budget on its own seed data. So are the platform's nightly CVE remediation builds."
        },
        {
          "type": "list",
          "items": [
            "**The build machine multiplies the charge, and the arithmetic runs one way in"
          ]
        },
        {
          "type": "text",
          "content": "each direction. Five machines are available — Small, Standard, Medium, Large, X-Large — metered at 0.5x, 1x, 2x, 4x and 8x the vCPU (Small and Standard on every tier, Medium from Team, Large from Business, X-Large from Enterprise). Above Standard a build that parallelises finishes sooner for roughly the same credits and one that does not costs the multiple, so a bigger machine can never cost less. Below Standard it mirrors: a CPU-bound build takes twice as long at half the vCPU and costs the same, while an I/O-bound one costs about half, so Small can never cost more**. That is why Small is offered on every tier as a budget option, and why a bigger machine is never suggested without measured speedup for that plugin."
        },
        {
          "type": "list",
          "items": [
            "A machine you cannot be given is refused, not substituted. Each machine is"
          ]
        },
        {
          "type": "text",
          "content": "a separate build daemon, so one the deployment has not provisioned is refused at submission. Serving it from the standard daemon would be wrong both ways: you would pay the multiple for standard speed, or get standard speed at a fraction of the price."
        },
        {
          "type": "list",
          "items": [
            "Small gets proportionally longer to finish. The build deadline scales with"
          ]
        },
        {
          "type": "text",
          "content": "the machine below Standard, so choosing the cheap option does not turn a long build into a timeout."
        },
        {
          "type": "text",
          "content": "Build capacity is separate, and is not a budget"
        },
        {
          "type": "text",
          "content": "Two limits bound builds, and only one of them is spent:"
        },
        {
          "type": "list",
          "items": [
            "CPU credits are a budget. Out of credits means a build is refused at"
          ]
        },
        {
          "type": "text",
          "content": "submission; a pack or the window reset fixes it."
        },
        {
          "type": "list",
          "items": [
            "Build slots are capacity. Each organization may hold a few builds in"
          ]
        },
        {
          "type": "text",
          "content": "flight at once, per scheduling class — Standard (starts as soon as a slot is free) and Flexible (starts later, with more room) — and a build over that cap WAITS rather than being refused: there is nothing to buy and nothing to fix. Small defaults to Flexible, because a half-speed build holds its slot about twice as long and would otherwise block the single Standard slot a free account keeps for an urgent fix. The Quotas page shows the counts under \"Build capacity\"; the refusal messages say which of the two you have hit, because the remedies are not the same."
        },
        {
          "type": "text",
          "content": "Two builds submitted at the same instant can both be admitted at the cap and each overshoot by its own cost, because admission checks the counter rather than reserving against it — a build's cost is not known until it has run. The overshoot is bounded by the slot caps and the per-build wall-clock bound, comes to at most a few percent of a period, is always in your favour, and is recorded in the usage ledger rather than hidden."
        },
        {
          "type": "text",
          "content": "Registry storage"
        },
        {
          "type": "text",
          "content": "Every other budget on this page is a per-period flow: it resets on QUOTA_RESET_DAYS and an account that hits one self-heals. storageBytes is a stock — it stays exactly where it is until you free space or buy capacity. That difference drives everything below, and it is why the Quotas page shows \"Does not reset\" for it instead of a reset date."
        },
        {
          "type": "table",
          "headers": [
            "Tier",
            "Registry storage"
          ],
          "rows": [
            [
              "Developer",
              "2 GB"
            ],
            [
              "Pro",
              "25 GB"
            ],
            [
              "Team",
              "60 GB"
            ],
            [
              "Business",
              "120 GB"
            ],
            [
              "Enterprise",
              "250 GB"
            ]
          ]
        },
        {
          "type": "text",
          "content": "A Storage Pack adds 10 GB on any tier, including Developer, and stacks (with a volume discount from four packs). Operators can override a tier with PLAN_TIER_<TIER>_STORAGE_BYTES or a single org through the quota API."
        },
        {
          "type": "text",
          "content": "With teams, the figure is the account's. Limits pool at the account root, so the number above is what the root and all its teams hold together — the usage shown on your Quotas page is the whole account's, and the 80% / 100% notices are computed from it. Enforcement at push time follows the same figure: a push is refused once the account's total, not just the pushing namespace's, is over the cap."
        },
        {
          "type": "text",
          "content": "How the number is calculated — and why it is in your favour"
        },
        {
          "type": "text",
          "content": "Usage is the sum of unique image layers, counted once each, not the sum of your images' sizes. Ten versions of a plugin that share a 400 MB base layer cost about 400 MB plus each version's own deltas — not 4 GB. Publishing a plugin to the marketplace does not double anything either: the public copy references the same bytes."
        },
        {
          "type": "text",
          "content": "The practical consequence is worth planning around:"
        },
        {
          "type": "list",
          "items": [
            "Publishing another version of an existing plugin is cheap — only its changed layers are new.",
            "Changing a base image is expensive — it is a new set of layers for every plugin that moves to it.",
            "A published plugin keeps costing you after you delete your private copy, because the published repository still references those bytes. Freeing them means unlisting or withdrawing the publication, not deleting a version."
          ]
        },
        {
          "type": "text",
          "content": "The figure covers your organization's own namespace plus the public repositories it has published. Anonymous marketplace submissions awaiting moderation are the platform's, never billed to a tenant."
        },
        {
          "type": "text",
          "content": "What happens at the cap"
        },
        {
          "type": "text",
          "content": "Enforcement is in the registry, at the moment a token is issued:"
        },
        {
          "type": "list",
          "items": [
            "Pushes are refused; pulls are not. At the cap the registry issues a token with push removed and pull intact, so existing images stay reachable and running pipelines are unaffected. A docker push then fails with a 403 from the registry protocol, which cannot carry an explanation — so if a push starts failing and nothing changed about your credentials, check your storage figure first. The platform records the reason on its side with the byte numbers, so support can confirm it immediately.",
            "There is a grace band. Pushes keep working to 10% above the cap (QUOTA_STORAGE_GRACE_PCT) before being refused. Because storage never resets, that band is a one-time buffer to prune or buy in — not a recurring allowance.",
            "An unverifiable cap refuses. If the quota service cannot be reached, or the usage scan is incomplete (which would under-count), the push is refused rather than allowed.",
            "You are told before it happens. Storage crosses the same 80% and 100% threshold notices every other quota uses, on the same channels, with the same opt-out."
          ]
        },
        {
          "type": "text",
          "content": "How to free space"
        },
        {
          "type": "list",
          "items": [
            "Retire plugin versions you no longer need. A version that any pipeline references cannot be removed — update the pipeline first. Deleting a version frees only the layers unique to it, which is why the prune surface shows the bytes each removal would actually recover rather than the version's apparent size.",
            "Unlist or withdraw a publication to stop paying for its public bytes.",
            "Add a Storage Pack at /dashboard/usage?tab=billing, which takes effect within a minute."
          ]
        },
        {
          "type": "text",
          "content": "Cancelling a Storage Pack or downgrading a tier is refused when it would leave you over the cap — storage cannot shrink on its own, so the alternative is an account that works until its next push."
        },
        {
          "type": "text",
          "content": "The Storage & cleanup overview"
        },
        {
          "type": "text",
          "content": "Usage & billing → Storage & cleanup (/dashboard/usage?tab=storage) shows in one place everything you can clean up, and links to the tool that does each part. Nothing is deleted from the page itself: each tool keeps its own preview, in-use checks and undo. The near-quota banner and a refused push's notice link here with Free up storage when the quota under pressure is storage."
        },
        {
          "type": "list",
          "items": [
            "Header: storage used against your quota, and an estimate of the figure after cleanup (used minus what retiring unused plugin versions would free).",
            "Teams: for an account with teams, an admin sees each team's share, with a button that switches into the team.",
            "Old plugin versions: the last automatic-tidy result, the bytes it can free now, and your auto-tidy setting, linking to Plugin Tidy and the storage reclaim list. The page does not run a preview when it loads.",
            "Recently deleted: how many items of each kind you can see are in the bin, and when the first is permanently deleted (\"permanently deleted in N days\"; items are kept SOFT_DELETE_RETENTION_DAYS, 30 by default). A kind that cannot be read right now says so, without hiding the rest.",
            "Message attachments and Stakeholder reports: the stored files and snapshots, linking to the inbox and to Reports.",
            "Operators in the system org with toolchain:operate also see Toolchain cleanup; a super admin sees Registry GC, with the schedule, the last runs (who ran it, images deleted, bytes freed, outcome) and the last preview."
          ]
        },
        {
          "type": "text",
          "content": "Each card loads on its own, with its own error and Retry; a card for a tool you may not use is not shown. With nothing waiting, the page says Nothing to clean up. In a read-only or impersonated session you can look, but the links that would change something say they need a writable session. Recent cleanup activity opens the audit log filtered to cleanup events."
        },
        {
          "type": "text",
          "content": "Not shown, because there is nothing for you to act on: build logs (not kept), build source archives (removed after the build), pipeline events, DORA data and compliance scan history (removed automatically after their retention period), application logs (LOG_RETENTION_HOURS), Ask conversations (kept only in your browser), audit exports (generated on demand), and pending marketplace submissions (the platform's, not your org's)."
        },
        {
          "type": "text",
          "content": "Threshold notices"
        },
        {
          "type": "text",
          "content": "Crossing 80% and 100% of a budget sends one notice per quota per period to the account root: an inbox message (message service), an email to the root's admins/owners and billing contacts (members whose Roles grant billing:manage, via platform's email relay), and a quota.threshold webhook when configured. Opt out on the root's Quotas page (PUT /quotas/:orgId/notice-settings). Each quota pod remembers which notices it has already seen claimed this period, so an org pinned at its cap costs no notice lookups per refusal."
        },
        {
          "type": "text",
          "content": "AI calls"
        },
        {
          "type": "text",
          "content": "aiCalls is a reservation quota: every AI surface — Ask how-to (feature: ask), an Ask agent turn (agent), an agent tool that generates in-process (agent-tool:propose_template), pipeline and plugin generation (pipeline-generate, plugin-generate) and stakeholder-report summaries (report-summary) — goes through one helper (api-server withAiCallReservation / reserveAiCallSlot) that:"
        },
        {
          "type": "list",
          "items": [
            "Resolves the model first. Whose key serves the call decides the charge, so the selection happens before any reservation: a request that names a provider uses the key it sends or else the organization's saved key for that provider, and a request that names none uses the Platform model. An AI-off org, an unloadable org key, a request naming no provider while the Platform model is disabled or outside its window (409 AI_PROVIDER_REQUIRED), or one naming the Platform model outside its window (503 PLATFORM_MODEL_SCHEDULED_OFF) fails here with nothing reserved.",
            "Waives the slot when the call costs the platform nothing — the call is still audited (quota.slot: \"waived\", waived: byok | impersonation | unweighted), counted on ai_quota_waived_total{feature,reason}, and recorded in the usage ledger with zero units, its model, key source and tokens:",
            "BYOK — keySource org or request: the customer pays the provider. The route's ordinary apiCalls is still charged.",
            "Impersonation — a sysadmin impersonation session (impersonatorId), mirroring the apiCalls exemption.",
            "Weight 0 — the model's AI_MODEL_WEIGHTS weight is 0. No model weighs 0 unless an operator sets it.",
            "Otherwise reserves the model's weight in units — 1 unless AI_MODEL_WEIGHTS says otherwise — attributed to the route, principal, feature, model and key source. The slot is consumed the moment the request is sent to the provider — an abort, a timeout or a provider error after the send keeps it, because the provider bills the tokens it processed — and refunded (with the same attribution) only when the call failed before the send.",
            "Reports the tokens after the call (slot.reportUsage): a zero-unit report write on the quota service's internal increment route that adds tokensIn / tokensOut to the call's hourly bucket. A lost report is counted on quota_usage_report_failures_total; enforcement is unaffected."
          ]
        },
        {
          "type": "text",
          "content": "What each surface costs. One Ask turn: one unit for the agent's reasoning, plus one per delegated generation it drafts (propose_pipeline, propose_plugin, propose_*_from_repo — each a separate model call) and one per in-process propose_template (its own slot, settled by the same consumed-at-send rule, its tokens on the turn's ask.agent.turn audit row as toolGenerations). propose_plugin_from_repo reads its repository analysis from the AI-free POST /pipelines/analyze/from-url (apiCalls only), so it costs one unit beyond the turn, not two. A scheduled report summary is attributed to the definition's owner (principalId, route schedule:report-summary) and draws on that owner's per-member share when one is set; a manual (re)draft is attributed to the request."
        },
        {
          "type": "text",
          "content": "Who pays. aiCalls is one pool per account: a service account calling /generate draws on the same pool as people (an AI call costs the same whoever makes it). The usage breakdown keeps them apart — every bucket carries principalType, so groupBy=principal shows service_account rows separately."
        },
        {
          "type": "text",
          "content": "Optional controls — all off by default, set by a billing contact on the account root (PUT /quotas/:orgId/notice-settings, billing:manage, audited as quota.notice_settings.update; null clears one):"
        },
        {
          "type": "table",
          "headers": [
            "Setting",
            "Effect",
            "Refusal"
          ],
          "rows": [
            [
              "aiCallsPerMemberPct (1–100)",
              "One person may spend at most this percent of the account's aiCalls limit per period (floor of 1 call). Read from the ledger (the member's counted − refunded units this period, across the account); service accounts are exempt.",
              "429 AI_MEMBER_SHARE_EXCEEDED — \"You've used your share of the organization's AI calls…\""
            ],
            [
              "aiTokenBudget",
              "Platform-key tokens (in + out) the account may spend per period. Checked before each reservation against what the period's reports already summed, so a call in flight can carry the total past it once.",
              "429 AI_TOKEN_BUDGET_EXCEEDED"
            ],
            [
              "AI_MODEL_WEIGHTS (env)",
              "Model-class weighting: JSON key → integer weight (0–100), e.g. {\"opus\":3,\"sonnet\":1,\"haiku\":1}. A key equal to the provider id wins, else the longest key contained in the model id; no match = 1. There are no built-in weights. Every deploy target's .env.example ships {\"sonnet\":3}.",
              "— (a heavier call reserves more units of the same cap)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Both 429s carry Retry-After (time to the period reset) and details.quota (limit = the share or budget, used, remaining, resetAt). The two controls are soft pre-checks in front of the atomic counter reservation — two concurrent calls from one member at the edge of the share can both pass, but the account cap itself stays exact. A failed read of either fails open (quota_ai_controls_fail_open_total)."
        },
        {
          "type": "text",
          "content": "What the Platform model costs. With the shipped AI_MODEL_WEIGHTS={\"sonnet\":3}, a Bedrock Haiku call reserves 1 unit and a Sonnet call 3. A how-to answer is one call. An agent-routed draft reserves the turn plus each delegated generation: on Haiku, the default Bedrock model, a turn that drafts once costs 2 units and one that drafts twice (ASK_MAX_TURN_GENERATIONS = 2) costs 3, so the Developer tier's 20 aiCalls is about 10 drafts a period. A call on an organization's own key (org or request) is waived, whatever the model. AiCallsQuotaDenialsHigh fires when more than 20 requests an hour are refused for this quota fleet-wide."
        },
        {
          "type": "text",
          "content": "Size bounds. Each unit's input is bounded, so a unit can't carry an unbounded bill: Ask's client-held history totals at most 32,000 characters (20 messages × 8,000 each), a refinement's previousConfig at most 64,000 serialized characters, every model call is capped at ASK_MAX_OUTPUT_TOKENS / AI_MAX_OUTPUT_TOKENS, and one Ask agent turn may start at most ASK_MAX_TURN_GENERATIONS (default 2) generations that charge their own aiCalls slot."
        },
        {
          "type": "text",
          "content": "Not metered, by design. The CLI agent in pipeline-manager runs on the operator's own local provider keys and never calls the platform's AI routes. The Dockerfile-generating AI plugin runs inside the customer's CodeBuild on the customer's keys. Neither touches aiCalls."
        },
        {
          "type": "text",
          "content": "Usage ledger"
        },
        {
          "type": "text",
          "content": "Usage is stored as hourly buckets (quota_usage_buckets): one document per org, hour, quota type, outcome and (principal, key, route, pipeline — plus, for AI calls, feature, model and key source), incremented in place. AI buckets also sum tokensIn / tokensOut from the after-the-call reports. Outcomes are counted, denied (a reservation refused at the cap), overshoot (metered calls already served that did not fit under the cap) and refunded. Denials, overshoots and refunds additionally keep a raw per-event row with the request id (quota_usage_events). GET /quotas/:orgId/usage and its CSV read the buckets, so a range's start is rounded down to its hour. groupBy is principal, route, pipeline, day, feature or model (one row per model × key source, so a BYOK model is its own row); every group carries tokensIn / tokensOut, feature groups feature, model groups model and keySource, and the CSV adds the same columns. Volume scales with the number of distinct active (principal × route × pipeline) combinations per hour, not with requests — about 32 MB for an account with 50 active combinations over the default 90-day retention (QUOTA_USAGE_EVENT_RETENTION_DAYS)."
        },
        {
          "type": "text",
          "content": "AI assistant usage report"
        },
        {
          "type": "text",
          "content": "The Quotas page shows AI assistant usage beside What used this: how much the org's AI features were used, and how often the drafts they produced were kept. It is free and behind the same quotas:read. Endpoint: GET /quotas/:orgId/ai-usage?from=&to=&interval=day|week&tz=&weekStart=monday|sunday[&includeDescendants=true][&format=csv] (default: the last 30 days, daily; at most 400 days)."
        },
        {
          "type": "list",
          "items": [
            "Usage (from the usage ledger's aiCalls buckets): calls (one per after-the-call usage report, i.e. per call that reached the provider, charged or not), units charged (counted − refunded, the same net What used this shows for AI calls) and tokens, per time bucket, per caller type (user sessions, service_accounts, system: internal services and scheduled work), per feature and, for a rollup, per team. Features fold onto a bounded catalog: ask, agent, agent-tool (every agent-tool:<name>), pipeline-generate, plugin-generate, report-summary, other.",
            "Acceptance: what users did with each AI-generated draft: accepted, edited_accepted (changed, then created) or discarded (closed, dismissed or replaced unused), for the draft-producing features agent, pipeline-generate and plugin-generate. The rate is (accepted + edited) / all outcomes, per bucket and per feature; it is blank with no outcomes. The dashboard's AI generation tabs (pipeline prompt and Git URL tabs, the plugin AI Builder) and the Ask panel's proposals (feature agent: Apply is accepted; Dismiss, a newer proposal, clearing the conversation or closing the panel with one pending is discarded) send one POST /ask-agent/draft-outcome per draft, carrying the draftId the generation issued with it (pipeline / plugin generate responses and done events, and each agent proposal event). A draft id is single use, lives about an hour and is bound to the org, the user and the producing feature (api-core AiDraftStore, in the shared Redis): a reused id is refused with 409, an unknown, forged or expired one, or one issued to another user, org or feature, with 400, and 503 when the store can't answer. Without Redis the store is in-process, so only ask-agent issues ids (its own agent drafts): pipeline / plugin generate then return drafts with no draftId, and the dashboard reports no outcome for them. ask-agent forwards a verified outcome on its own service identity to the quota service's internal increment route (draftOutcome), which counts it into hourly ai_draft_outcome_buckets. The forward carries an outcomeId derived from the draft id, and quota keeps a receipt per outcomeId (ai_draft_outcome_receipts, expiring after twice the draft-id lifetime), so an outcome is counted once even when a forward that timed out had in fact landed. When the forward fails, ask-agent gives the draft id back and answers 503 with Retry-After: 5, and the client sends the outcome again. The response's acceptanceSince says when the org's first outcome was recorded (null when none has been), so a range before it shows usage only.",
            "Never per person. Usage is grouped by caller type and team, never by principal; no response or CSV row carries a user id, name or email. The draft-outcome store holds org, feature, outcome, hour and a count, and nothing else: no user id, no prompt, no draft content. Its receipts hold only a one-way hash of the draft id and a time (no org, no user, no outcome). That is also why the outcome is not an audit action (every audit row carries its actor) and why it lives beside the ledger in Mongo rather than in a Postgres reporting table: the report divides one by the other per bucket, under the same scope, granularity and retention.",
            "Scope. By default the org's own usage. includeDescendants=true rolls up over the account (the org and its teams), with a per-team breakdown by team name, and is honoured only for a reports:rollup holder (the reporting rule). Anyone else silently gets their own org.",
            "Calendar. Buckets honour tz / weekStart with the same parsers the reporting dashboards use. The panel sends the org's report timezone and week start (or the browser's zone). The ledger is hourly in UTC, so in a zone whose offset is not a whole hour (e.g. Asia/Kolkata) a boundary hour falls wholly on one side.",
            "Call counts come from the ledger buckets' calls counter: one per after-the-call usage report, i.e. per call that reached the provider (BYOK and weight-0 calls included).",
            "Costs. Reading the report is free. A draft-outcome ping costs nothing: it is mounted outside the /ask-agent apiCalls meter and check and outside the per-org Ask rate limit (an exhausted org still records outcomes, and they never use up its Asks); it keeps auth, the Ask access check, ai_generation, the org's AI switch and its per-user cap (ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN, default 20). It is counted on ai_draft_outcomes_total{feature,outcome,kind,prompt_version} (failed forwards, each answered 503 for a retry: ai_draft_outcome_forward_failures_total, alerting as AiDraftOutcomeForwardFailures past 5 in an hour).",
            "What a draft was, for the operator. kind (the Ask proposal kind, such as pipeline-edit or report; none for a pipeline or plugin generate draft) and prompt_version (the generator's prompt version, such as ask-agent@8, pipeline-generate@7 or plugin-generate@3) are bound to the draft id when the generator issues it and read back from the redeemed record. The browser never sends them, and a body that names them changes nothing. Both are bounded: a kind outside the Ask proposal kinds or a version outside the feature's own family is dropped at issue and counted as none. They live on the Prometheus counter only: the quota count, the AI assistant usage report and its CSV stay per org and feature, and still nothing names a person. The outcomes stay accepted, edited_accepted and discarded: an Apply that fails or finds the draft stale is not an outcome, because Apply can be retried. A draft's outcome is counted once because its id is redeemed once."
          ]
        }
      ],
      "anchor": "where-it-is-mounted",
      "subAnchors": [
        "what-is-not-counted",
        "hot-path-cost-check-cache-fast-timeout-batched-increments",
        "automation-calls",
        "machine-ingest-metered-never-refused",
        "exempt-routes",
        "when-a-budget-runs-out",
        "cpu-credits",
        "what-is-charged-and-what-is-not",
        "build-capacity-is-separate-and-is-not-a-budget",
        "registry-storage",
        "how-the-number-is-calculated-and-why-it-is-in-your-favour",
        "what-happens-at-the-cap",
        "how-to-free-space",
        "the-storage-cleanup-overview",
        "threshold-notices",
        "ai-calls",
        "usage-ledger",
        "ai-assistant-usage-report"
      ]
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Setting",
            "Effect"
          ],
          "rows": [
            [
              "PLAN_TIER_<TIER>_API_CALLS, PLAN_TIER_<TIER>_AUTOMATION_CALLS",
              "Per-tier budgets (Environment variables)"
            ],
            [
              "QUOTA_RESET_DAYS",
              "Period length (default 3)"
            ],
            [
              "QUOTA_AUTOMATION_GRACE_PCT",
              "Soft band above the automationCalls cap (default 10, 0 = hard)"
            ],
            [
              "QUOTA_STORAGE_GRACE_PCT",
              "Push grace band above the storageBytes cap (default 10, 0 = hard)"
            ],
            [
              "QUOTA_CPU_CREDITS_PERIOD_DAYS",
              "cpuCredits period length (default 30)"
            ],
            [
              "QUOTA_CHECK_CACHE_TTL_MS, QUOTA_CHECK_DENIED_CACHE_MS",
              "Per-pod check cache (5 s allowed / ≤ 60 s denied)"
            ],
            [
              "QUOTA_CHECK_TIMEOUT_MS",
              "Check read budget before failing open (300 ms)"
            ],
            [
              "QUOTA_INCREMENT_FLUSH_MS, QUOTA_INCREMENT_BUFFER_MAX",
              "Increment batching interval (1 s; 0 = per request) and buffer bound"
            ],
            [
              "QUOTA_USAGE_EVENT_RETENTION_DAYS",
              "Usage-ledger retention (buckets and raw rows)"
            ],
            [
              "QUOTA_THRESHOLD_NOTICES_ENABLED",
              "Inbox/email/webhook threshold notices"
            ],
            [
              "AI_MODEL_WEIGHTS",
              "aiCalls units per model class (default: every model 1) — see AI calls"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Adding a route. Put it under a prefix that already mounts apiCallsQuota, or mount it for the new prefix. Never add a per-route meterQuotaOnSuccess(…, 'apiCalls') under a covered prefix — the route-coverage test fails a route metered twice. A route that genuinely must not be metered or checked needs a QUOTA_EXCEPTIONS entry with its reason in that service's test/route-coverage.test.ts; a new console-polling read belongs in QUOTA_EXEMPT_ROUTES. The generated route tables (frontend/src/generated/route-table/*.json) show each route's quota: { metered, checked, exempt }."
        }
      ],
      "anchor": "configuration"
    },
    {
      "id": "related",
      "title": "Related",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Billing Add-on Bundles — limits, pooling, the usage ledger",
            "Error Handling — the QUOTA_EXCEEDED error code",
            "Service Mesh — the internal routes the quota service calls (and is called on)"
          ]
        }
      ],
      "anchor": "related"
    }
  ],
  "sourceDoc": "docs/quotas.md"
};
