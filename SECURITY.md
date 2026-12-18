# Security Policy

## Reporting a vulnerability

**Please do not open a public issue, pull request or discussion for a security problem.**

Report it privately through GitHub's private vulnerability reporting:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability** (under *Advisories*).
3. Describe the issue, the affected component and version, and how to reproduce it. A proof of concept, logs or a minimal configuration help a lot.

The report is visible only to you and the maintainers. We will discuss it with you in the draft security advisory, agree on a fix and a disclosure date, and credit you in the published advisory unless you ask us not to.

Please give us a reasonable chance to fix the issue before disclosing it publicly, and do not access, modify or delete data that is not yours while investigating.

## Response targets

These are targets, not contractual guarantees:

| Stage | Target |
|---|---|
| Acknowledge the report | within 3 business days |
| Initial assessment (validity, severity) | within 7 days |
| Fix released — Critical | within 7 days of confirmation |
| Fix released — High | within 30 days of confirmation |
| Fix released — Medium / Low | in a regular release, typically within 90 days |

We will keep you updated in the advisory thread while we work on it. When a fix ships, we publish a GitHub security advisory (with a CVE where one applies) describing the affected and fixed versions.

## Supported versions

Pipeline Builder ships continuously. Each npm package (`@pipeline-builder/*`) and container image (`ghcr.io/pipeline-builder-holdings/*`) is versioned independently, and **only the latest released minor version of each is supported**. Security fixes go into a new release; older versions are not patched. Upgrade to the newest release to receive fixes.

| Version | Supported |
|---|---|
| Latest minor of each package / image | Yes |
| Anything older | No |

## Scope

In scope: the code in this repository — the platform services and frontend, the `@pipeline-builder/*` npm packages, the container images the release publishes, the official plugin catalog under `deploy/plugins/`, and the deployment tooling under `deploy/`.

Out of scope: vulnerabilities in third-party dependencies or upstream images that are already publicly known (report those upstream — we pick fixes up through our dependency audit and image rescans); findings that require an already-compromised host or cluster-admin access; and missing hardening without a demonstrated impact.

## How releases are protected

For context when assessing an issue:

- Container images are scanned before they are published (fixable findings at or above the `GRYPE_FAIL_ON` severity — Critical by default — block the release), signed keyless with Sigstore cosign, and carry an SPDX SBOM attestation. Deploy manifests pin images by verified digest.
- Published images and third-party images pinned in the deploy tree are rescanned nightly for newly disclosed vulnerabilities.
- npm packages are published from the release workflow through npm trusted publishing (GitHub OIDC); CI holds no npm token. Every version carries a provenance attestation naming this repository and `.github/workflows/release.yml`.
- Every pull request runs dependency auditing, secret scanning and CodeQL.

## Threat model

### Connector self-upgrade

An account connector set up with `pipeline-manager infra setup-account --self-upgrade` can be upgraded from the dashboard: the platform asks it for a version number, and a job script the customer installed (pinned by sha256 in the stack) installs that release from registry.npmjs.org only if its checksum, npm registry signature and repository/workflow-pinned provenance attestation verify and it is at least 24 hours old. The new release's template renderer runs sandboxed without AWS credentials, the upgrade machinery is locked by the stack policy, and the upgrade role has no `cloudformation:UpdateStack` or `SetStackPolicy` and cannot change its own permissions. The design is in [docs/aws-deployment.md](docs/aws-deployment.md#self-upgrade-opt-in). These risks remain and are accepted:

1. A compromised release pipeline (CI) can publish a signed, provenance-attested malicious release that runs on every opted-in connector whose admin clicks Upgrade; the 24 h age gate, human click, audit and notifications limit this; nothing prevents it. Provenance is checked by the registry signature plus a repo/workflow-pinned attestation payload, not a full Sigstore chain verification.
2. With --deploy, the boundary must allow assuming the CDK bootstrap roles (admin-equivalent), so risk 1 becomes account-admin; setup-account warns on --deploy --self-upgrade without --permissions-boundary.
3. The installed (human-chosen) job is the enforcement point for the lock check and guard; a bug in it is limited only by UpgradeRole's scoping and the boundary. The job itself only changes when a human re-runs setup-account.
4. The sandboxed renderer can make network calls and sees the stack parameters (non-secret).

Also:

- **The renderer sandbox has network access.** Node's permission model limits it to reading its own file and forbids child processes, workers and native addons, and it runs with an empty environment, but it does not block outbound network connections.
- **The Sigstore chain is not verified.** The provenance attestation's DSSE signature, its Fulcio certificate chain and its Rekor inclusion proof are not checked by the job; it relies on npm having verified the Sigstore bundle at publish time, on the registry's ECDSA signature over the release, and on the attestation naming the tarball's sha512, this repository and `.github/workflows/release.yml`.
- **The renderer has not yet been exercised on Node 20.** The upgrade project runs Node.js 20, where the permission model is experimental (`--experimental-permission`), and the sandboxed renderer has not yet been run there, so the first real upgrade of a connector may be its first run on Node 20. Run `pipeline-manager infra upgrade-check` before the first upgrade of a connector.
