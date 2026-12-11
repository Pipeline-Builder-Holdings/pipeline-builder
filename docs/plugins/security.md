---
layout: default
title: Security Plugins
description: 34 security plugins — SAST, SCA, secret detection, container scanning, and license compliance.
---

# Security Plugins

Static analysis, dependency scanning, secret detection, container scanning, and license compliance.

```mermaid
flowchart LR
    Code[Source Code] --> SAST[SAST]
    Code --> Secrets[Secret Detection]
    Code --> SCA[SCA / License]
    Code --> Container[Container Scan]
    Code --> LangSec[Language Security]

    SAST --> snyk-nodejs["snyk-nodejs (+ 6 lang variants)"]
    SAST --> sonarcloud-nodejs["sonarcloud-nodejs (+ 6 lang variants)"]
    SAST --> trivy["trivy (filesystem + config + image, language-agnostic)"]
    SAST --> veracode & checkmarx & fortify
    SAST --> semgrep

    Secrets --> git-secrets & gitguardian

    SCA --> dependency-check & mend & prisma-cloud
    SCA --> license-checker

    Container --> docker-lint

    LangSec --> bandit & gosec & govulncheck
    LangSec --> brakeman & bundler-audit & cargo-audit
    LangSec --> dotnet-security-scan & npm-audit

    snyk-nodejs & sonarcloud-nodejs & trivy & veracode & checkmarx & fortify & semgrep --> Reports([Security Reports])
    git-secrets & gitguardian --> Reports
    dependency-check & mend & prisma-cloud & license-checker --> Reports
    docker-lint --> Reports
    bandit & gosec & govulncheck & brakeman & bundler-audit & cargo-audit & dotnet-security-scan & npm-audit --> Reports
```

## What "always fails" covers

A security step stops the pipeline when its **scan command exits non-zero**: `failureBehavior` decides what a failed step does, and on a security plugin it is always `fail`. Whether a scan exits non-zero on a finding is up to its threshold, so each plugin's threshold has a **floor** (the spec's `policyEnv`): a pipeline step may make it stricter, but a value weaker than the floor is refused when the pipeline or template is saved, with `400 SCAN_THRESHOLD_BELOW_FLOOR` naming the step and the key. So is a `{{ … }}` template in one of these keys, since what it resolves to can't be checked at save.

| Plugin | Threshold key | Default | Floor (weakest value accepted) |
|--------|---------------|---------|--------------------------------|
| npm-audit | `AUDIT_LEVEL` | `high` | `high` (`info`, `low` and `moderate` are stricter) |
| snyk-* (7) | `SNYK_SEVERITY_THRESHOLD` | `high` | `high` (`low` and `medium` are stricter) |
| semgrep | `SEMGREP_SEVERITY` | `ERROR,WARNING` | must include `ERROR` |
| trivy | `TRIVY_FAIL_ON` | `HIGH,CRITICAL` | must include `HIGH` and `CRITICAL` |
| dependency-check | `DC_FAIL_ON_CVSS` | `7` | `7` or lower |
| docker-lint | `HADOLINT_SEVERITY` | `warning` | `error` or stricter (`ignore` and `none` are refused) |
| checkmarx | `CX_SEVERITY_THRESHOLD` (KICS `--fail-on`) | `critical,high` | must include `critical` and `high` |
| veracode | `VERACODE_SEVERITY_THRESHOLD` (pipeline scan `--fail_on_severity`) | `Very High, High` | must include `Very High` and `High` |
| gitguardian | `GG_EXIT_ZERO` | `false` | `false` (`true` passed every finding) |

The floor applies to the value wherever a pipeline sets it: the step's `env`, a non-namespaced metadata key (`global`, `defaults.metadata`, the plugin reference's `metadata`, the step's `metadata`), `aws:cdk:pipelines:codebuildstep:env`, and the build-environment `environmentVariables`. The other scanners have no weaker setting to guard: `bandit`, `gosec`, `govulncheck`, `cargo-audit`, `bundler-audit`, `brakeman`, `dotnet-security-scan` and `git-secrets` (Gitleaks on every leak, TruffleHog on a verified live credential) fail on any finding; `BANDIT_SEVERITY`, `BANDIT_CONFIDENCE` and `BRAKEMAN_CONFIDENCE` only filter which findings are reported, and every level still fails on a high-severity one.

What it does **not** cover:

- **Commands a step adds.** `preCommands`, `postCommands` and the install hooks run in the same shell as the scan, so they can change what it does. Review them like code.
- **Knobs that choose what is scanned**, not how strictly: `TRIVY_SCAN_TARGETS`, `TRIVY_IGNORE_UNFIXED`, `SEMGREP_RULES`, `SCAN_MODE`, `DC_SUPPRESSION_FILE`, `GITLEAKS_CONFIG`.
- **Policies held by a SaaS scanner.** `sonarcloud-*` fail on the project's quality gate, `checkmarx` (cx One scans), `mend` and `prisma-cloud` (twistcli) on the policy configured in the vendor's console; `checkov` (`prisma-cloud` IaC) fails on any failed check. `fortify` submits the scan and does not wait for results, so it fails only when the submission fails: review findings in Fortify. `license-checker` enforces `LICENSE_DENY` only when you set it (empty by default: report only).
- **A plugin's category.** It is declared by the plugin's author. An upload whose name or keywords look like a scanner (`sast`, `vuln`, `secret`, `cve`, `scan`…) but whose category isn't `security` gets a warning. Once a plugin has a version, its security status is locked for that plugin name: a new or re-uploaded version that moves into or out of `security`, and an edit of a version's category that would, are refused with `409 PLUGIN_CATEGORY_LOCKED`; publish it under a new name instead.

## Getting past a failing scan

A failed scan stops the pipeline, and `failureBehavior: warn` is refused on a security step. When a team must ship anyway (a fix is coming from upstream, a finding is a false positive), it exempts the **one step**, for a short time, with a second person's approval:

1. **Request**: on the pipeline's **Plugin security** tab, **Request exemption**: pick the security step, give a reason and 1–14 days (`pipelines:write`). Or `pipeline-manager exemption request --pipeline-id <id> --step Security/npm-audit --reason "…" --days 7`, or `POST /api/pipelines/:id/step-exemptions` with `{ "stepKey": "Security/npm-audit", "reason": "…", "days": 7 }`. A **person** must ask: a request with a service account or an access key (`PLATFORM_TOKEN`) is refused (`STEP_EXEMPTION_HUMAN_REQUIRED`), since the human holding that key could then approve "someone else's" request; sign the CLI in with `pipeline-manager auth login`. The request records the plugin, version and image digest the step runs now. Everyone in the org's inbox is told a request waits.
2. **Approve**: a *different* person with `compliance:write` approves or rejects it in **Compliance → Settings → Scan-step exemptions** (the queue for the whole org) or on the pipeline's tab, after a passkey step-up on an MFA session (`PUT …/step-exemptions/:exemptionId/review`). The requester can't approve their own. The one exception: an admin who is the **sole member of a single-seat account** (no teams, no pending invitation) may, because no second approver can exist there; that approval is recorded as `sole_member`. Approval re-checks the request against the pipeline: if the step was removed, is no longer a security step, or now runs a different plugin, version or image, it is refused (`STEP_EXEMPTION_STALE`); withdraw it and request again. The requester is told of the decision.
3. **Effect**: from the pipeline's next synth (a dashboard deploy through an account connector included), and until the expiry, that step runs non-blocking: the scan still runs and uploads its report, but its failure no longer stops the pipeline. The synth output names the step, who approved it and until when (`pipeline-builder:step-exempted`); the pipeline page marks the step **Exempt until …**. It applies only while the step still runs the plugin, version and image it was granted for: swap the plugin under the same step name, or move it to another version, and synth warns (`pipeline-builder:step-exemption-mismatch`) and the step blocks.
4. **End**: it lapses on its own at the expiry, or anyone with `pipelines:write` revokes it earlier (**Revoke** on the tab, `pipeline-manager exemption revoke`, or `DELETE …/step-exemptions/:exemptionId`; a requester **withdraws** a pending request the same way). The requester is told two days before the expiry.
   - **The expiry is enforced by the step's own build.** The exempted step's build checks the clock against the expiry baked in at synth (`EXEMPT_UNTIL`): past it, the first failing command fails the step with its own exit code, like an unexempted security step. So an execution retried after the expiry, or one that waited at a manual approval past it, blocks.
   - **A revoke takes effect at the next synth / run.** An execution already in flight was built with the exemption and keeps it, but only until its expiry (the bound above).
   - **A sole-member approval lapses when the account grows**: once the account has a second seat, an invitation or a team, the next read of the active exemptions (every synth) revokes it (audited as a revoke with `trigger: sole_member_lapsed`) and the step blocks; a second person must approve a new request.

Every request, approval, rejection and revoke is in the audit log (`pipeline.step_exemption.*`, the **Exemptions** quick filter); the counters `step_exemption_requested_total`, `step_exemption_approved_total{approval}`, `step_exemption_rejected_total` and `step_exemption_revoked_total{by}` count them, and the **Security** report lists the exemptions in force next to the accepted risks. What it can't do: tell whether two accounts belong to two people — one person holding two accounts satisfies the two-person rule on a multi-seat account; the audit log names both accounts. An exemption covers the whole step, so a NEW finding in that step during the window also passes: keep it short.

## Open Source

| Plugin | Type | Compute | Secrets | Key Env Vars |
|--------|------|---------|---------|--------------|
| snyk-nodejs | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| snyk-python | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| snyk-java | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| snyk-go | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| snyk-dotnet | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| snyk-ruby | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| snyk-rust | SAST/SCA | SMALL | `SNYK_TOKEN` | `SNYK_SEVERITY_THRESHOLD` |
| sonarcloud-nodejs | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| sonarcloud-python | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| sonarcloud-java | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| sonarcloud-go | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| sonarcloud-dotnet | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| sonarcloud-ruby | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| sonarcloud-rust | SAST | SMALL | `SONAR_TOKEN` | `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` |
| trivy | SCA/IaC/Container | SMALL | None | `TRIVY_SCAN_TARGETS`, `TRIVY_SEVERITY`, `TRIVY_FORMAT`, `TRIVY_FAIL_ON`, `TRIVY_IMAGE`, `TRIVY_IMAGE_INPUT` |
| dependency-check | SCA | MEDIUM | `NVD_API_KEY` (optional) | `DC_VERSION`, `DC_FAIL_ON_CVSS`, `DC_FORMAT`, `DC_SUPPRESSION_FILE` |
| semgrep | SAST | MEDIUM | `SEMGREP_APP_TOKEN` (optional) | `SEMGREP_RULES`, `SEMGREP_SEVERITY` |

## Enterprise (Vendor)

| Plugin | Type | Compute | Secrets | Key Env Vars |
|--------|------|---------|---------|--------------|
| veracode | SAST/DAST | MEDIUM | `VERACODE_API_ID`, `VERACODE_API_KEY` | `VERACODE_SCAN_TYPE`, `VERACODE_APP_NAME`, `VERACODE_SEVERITY_THRESHOLD` |
| checkmarx | SAST/SCA/IaC | MEDIUM | `CX_CLIENT_SECRET` | `CX_SCAN_TYPE`, `CX_PROJECT_NAME`, `CX_TENANT`, `CX_SEVERITY_THRESHOLD` |
| fortify | SAST | MEDIUM | `FOD_CLIENT_ID` + `FOD_CLIENT_SECRET` or `FORTIFY_SSC_TOKEN` | `FORTIFY_SCAN_TYPE`, `FORTIFY_APP_NAME` |
| prisma-cloud | Container/IaC | MEDIUM | `PRISMA_ACCESS_KEY`, `PRISMA_SECRET_KEY` (optional; needed with `PRISMA_CONSOLE_URL` for twistcli image scans — the default `iac` scan runs Checkov without them) | `PRISMA_SCAN_TYPE` (`iac`, `image`, `all`), `PRISMA_CONSOLE_URL`, `DOCKER_IMAGE` |
| mend | SCA/License | SMALL | `MEND_API_KEY`, `MEND_ORG_TOKEN` | `MEND_SCAN_TYPE`, `MEND_PRODUCT_NAME` |

## Secret Detection

| Plugin | Compute | Secrets | Key Env Vars |
|--------|---------|---------|--------------|
| git-secrets | SMALL | None | `GITLEAKS_VERSION`, `SCAN_MODE`, `REPORT_FORMAT` |
| gitguardian | SMALL | `GITGUARDIAN_API_KEY` | `GG_SCAN_TYPE`, `GG_EXIT_ZERO` |

## Container & License

| Plugin | Compute | Secrets | Key Env Vars |
|--------|---------|---------|--------------|
| docker-lint | SMALL | None | `HADOLINT_SEVERITY`, `HADOLINT_VERSION`, `DOCKLE_VERSION`, `DOCKER_IMAGE` |
| license-checker | SMALL | None | `LICENSE_DENY` |

## Language-Specific Security

| Plugin | Language | Type | Compute | Secrets | Key Env Vars |
|--------|----------|------|---------|---------|--------------|
| bandit | Python | SAST | SMALL | None | `BANDIT_SEVERITY`, `BANDIT_CONFIDENCE` |
| brakeman | Ruby | SAST | SMALL | None | `BRAKEMAN_CONFIDENCE` |
| bundler-audit | Ruby | SCA | SMALL | None | None |
| cargo-audit | Rust | SCA | SMALL | None | None |
| dotnet-security-scan | .NET | SAST/SCA | SMALL | None | None |
| gosec | Go | SAST | SMALL | None | None |
| govulncheck | Go | SCA | SMALL | None | None |
| npm-audit | Node.js | SCA | SMALL | None | `AUDIT_LEVEL` |

---

Some security plugins with multi-language support (snyk, sonarcloud) are split into language-specific variants. The base plugin (e.g., `snyk-nodejs`, `sonarcloud-nodejs`) covers Node.js projects. Use the language-suffixed variant (e.g., `snyk-python`, `sonarcloud-java`) for other languages — each variant includes the security tool plus the appropriate language runtime. `trivy` is a single language-agnostic plugin: `trivy fs`/`trivy config` scan lockfiles and IaC/config statically, so no language runtime is required.

Several plugins bundle more than one engine for broader coverage out of the box:

- `git-secrets` runs both **Gitleaks** and **TruffleHog**, so leaked credentials are caught by two independent detectors.
- `docker-lint` pairs **Hadolint** (Dockerfile best practices) with **Dockle** (CIS benchmark compliance).
- `checkmarx` adds **KICS** for infrastructure-as-code scanning alongside its SAST/SCA engines; `prisma-cloud` bundles **Checkov** for IaC compliance.
- `trivy` scans dependencies (`trivy fs`) and IaC misconfigurations (`trivy config`) in a single run by default (`TRIVY_SCAN_TARGETS=fs,config`); add `image` to also scan a container image (`trivy image`) — a `docker save` tarball from an earlier step's artifact (`TRIVY_IMAGE_INPUT`), a pullable reference (`TRIVY_IMAGE`), or else the image a `docker-build` step recorded in `docker-output/image-name.txt`. The `fs` and `image` scans fail the step on `HIGH` and `CRITICAL` findings (`TRIVY_FAIL_ON`, which a step may extend but not weaken); the `config` scan reports only. `TRIVY_IGNORE_UNFIXED=true` skips findings with no fix, and `PB_UPLOAD_SECURITY_REPORTS=true` uploads JSON or SARIF reports to the platform.

Each plugin writes its findings to a dedicated report directory (e.g., `snyk-reports/`, `trivy-reports/`), so results are preserved as build artifacts regardless of outcome. A security plugin always stops the pipeline when its scan fails: its `failureBehavior` is `fail`, and `warn` or `ignore` is refused on the plugin's spec and on any pipeline or template step that uses it (`FAILURE_BEHAVIOR_NOT_ALLOWED`). A plugin's security status is locked per plugin name (`PLUGIN_CATEGORY_LOCKED`): neither an edit nor a new version can move it into or out of `security`. See [What "always fails" covers](#what-always-fails-covers).
