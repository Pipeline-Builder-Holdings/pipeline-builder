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

## Getting past a failing scan

A failed scan stops the pipeline, and `failureBehavior: warn` is refused on a security step. When a team must ship anyway (a fix is coming from upstream, a finding is a false positive), it exempts the **one step**, for a short time, with a second person's approval:

1. **Request** — `POST /api/pipelines/:id/step-exemptions` with `{ "stepKey": "Security/npm-audit", "reason": "…", "days": 7 }` (`pipelines:write`). The step must be a security step of that pipeline; `days` is at most 14; the reason is required.
2. **Approve** — a *different* person with `compliance:write` approves it (`PUT …/step-exemptions/:exemptionId/review`, `{ "decision": "approved" }`, after a passkey step-up). The requester can't approve their own. The one exception: an admin who is the **sole member of a single-seat account** (no teams, no pending invitation) may, because no second approver can exist there; that approval is recorded as `sole_member`.
3. **Effect** — from the pipeline's next run until the expiry, synth runs that step as non-blocking: the scan still runs and uploads its report, but its failure no longer stops the pipeline. The synth output names the step, who approved it and until when (`pipeline-builder:step-exempted`).
4. **End** — it lapses on its own at the expiry, or anyone with `pipelines:write` revokes it earlier (`DELETE …/step-exemptions/:exemptionId`); either way the step blocks again from the next run.

Every request, approval, rejection and revoke is in the audit log (`pipeline.step_exemption.*`). What it can't do: tell whether two accounts belong to two people — one person holding two accounts satisfies the two-person rule on a multi-seat account; the audit log names both accounts. An exemption covers the whole step, so a NEW finding in that step during the window also passes: keep it short.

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
| veracode | SAST/DAST | MEDIUM | `VERACODE_API_ID`, `VERACODE_API_KEY` | `VERACODE_SCAN_TYPE`, `VERACODE_APP_NAME` |
| checkmarx | SAST/SCA/IaC | MEDIUM | `CX_CLIENT_SECRET` | `CX_SCAN_TYPE`, `CX_PROJECT_NAME`, `CX_TENANT` |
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
| docker-lint | SMALL | None | `HADOLINT_VERSION`, `DOCKLE_VERSION`, `DOCKER_IMAGE` |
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
- `trivy` scans dependencies (`trivy fs`) and IaC misconfigurations (`trivy config`) in a single run by default (`TRIVY_SCAN_TARGETS=fs,config`); add `image` to also scan a container image (`trivy image`) — a `docker save` tarball from an earlier step's artifact (`TRIVY_IMAGE_INPUT`), a pullable reference (`TRIVY_IMAGE`), or else the image a `docker-build` step recorded in `docker-output/image-name.txt`. Findings are report-only unless `TRIVY_FAIL_ON` names severities (for example `CRITICAL`); `TRIVY_IGNORE_UNFIXED=true` skips findings with no fix, and `PB_UPLOAD_SECURITY_REPORTS=true` uploads JSON or SARIF reports to the platform.

Each plugin writes its findings to a dedicated report directory (e.g., `snyk-reports/`, `trivy-reports/`), so results are preserved as build artifacts regardless of outcome. A security plugin always stops the pipeline when its scan fails: its `failureBehavior` is `fail`, and `warn` or `ignore` is refused on the plugin's spec and on any pipeline or template step that uses it (`FAILURE_BEHAVIOR_NOT_ALLOWED`). A version's category can't be edited into or out of `security` (`PLUGIN_CATEGORY_LOCKED`); upload a new version instead.
