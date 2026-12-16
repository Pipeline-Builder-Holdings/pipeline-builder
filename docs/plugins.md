---
layout: default
title: Plugins
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Plugins

## What Are Plugins?

Plugins are reusable build step definitions: a `plugin-spec.yaml`, usually with a Dockerfile, packaged as a ZIP. Create them once and reference them across pipelines. Every plugin runs as a step in AWS CodePipeline, most of them as a CodeBuild step in the plugin's own container image.

## Plugin Categories

Plugins are grouped into 10 categories covering the full CI/CD lifecycle. Live counts and the top plugins in each are on the public plugin directory (`/plugins`).

| Category | Description | Pipeline stage |
|----------|-------------|----------------|
| Language | Build and test toolchains for Node, Python, Java, Go, Rust, .NET, Ruby, PHP and C/C++, pinned on shared base images. | Build |
| Security | Find problems before they ship: SAST, dependency (SCA) and secret scanning, container and IaC checks. | Build · Test |
| Quality | Linters, formatters, type checks and coverage gates that keep a codebase consistent. | Build · Test |
| Monitoring | Post-deploy checks, observability hooks and release markers. | Post-deploy |
| Artifact & Registry | Package and publish what you build: container images, npm/PyPI/Maven packages, S3 artifacts. | Publish |
| Deploy | Ship to AWS and beyond: CloudFormation/CDK, ECS, Lambda, Kubernetes, and cross-cloud deploys. | Deploy |
| Infrastructure | Synthesize and validate infrastructure as code, plus approval gates between stages. | Synth · Gate |
| Testing | Unit, integration, end-to-end, load and contract testing runners. | Test |
| Notification | Tell people what happened: Slack, Teams, email and webhook notifications. | Any stage |
| AI | AI-assisted steps, e.g. generating Dockerfiles or reviewing changes. | Any stage |

## Plugin catalog

Every listed plugin has a public page in the plugin directory at `/plugins`, and you don't need to sign in to see it. Search as you type (press `/` to jump to the search box). Filter by category, trust tier, license, compute size, rating or whether a plugin needs secrets. Open a plugin to see its README, versions, required configuration, supply-chain details (signature, image digest, vulnerability scan, SBOM) and reviews.

- Official plugins (publisher `pipeline-builder`) are available in every workspace without installing.
- Each plugin page shows a pipeline reference you can copy, e.g. `plugin: { name: trivy, filter: { version: '^1' } }`, or `plugin: { publisher: acme, name: terraform-plan }` for another publisher's listing. Put the version in `filter`: a `version` key beside `name` is refused, not silently ignored.
- When you're signed in, the in-app catalog (**Plugins → Catalog**) shows the same listings with your organization's state for each: whether it's installed, the version your pipelines resolve to, whether installing needs approval, and whether your policy blocks it.
- The trust-tier badge (Official, Verified, Community, Unverified) always sits beside the plugin icon. A vendor logo alone never signals trust.
- If you're signed out, **Sign in to install** takes you through sign-in and straight back to the same plugin. The sign-in link `/login?returnTo=<page>` also works as a bookmark.

## Installing Plugins

To use a plugin that another publisher listed, your organization installs it: choose **Install** in the catalog. Your own organization's plugins need no install, and Official plugins (publisher `pipeline-builder`) are installed implicitly for everyone. Installing is free on every plan and uses no quota.

| Version policy | New synths resolve to |
|----------------|-----------------------|
| pinned | Exactly the installed version |
| patch | New patch versions (~installed) |
| minor (default) | New minor and patch versions (^installed) |
| latest | The newest stable version, never across a version the publisher marked breaking |

- A new major never flows in automatically. Approvers are told when one is available, with the changelog and the vulnerability delta. To upgrade, change the install's version or policy.
- A pipeline step can narrow the install's range with `filter.version`, never widen it (`PLUGIN_NOT_INSTALLED`, reason `version_outside_install`).
- Implicit Official installs use policy `minor` inside the lowest live major. Create an explicit install to pin a version, change the policy or move to a new major. If you uninstall it, the implicit install applies again.
- Installing needs `plugins:install`. Your policy may require approval for the listing's tier (by default Community and Unverified). If it does and you don't hold `plugin_installs:manage`, the install becomes a request, which holders of `plugin_installs:manage` approve or deny under **Plugins → Security → Approvals**. You're told the outcome.
- Yanked versions never resolve for a listing. Version ranges skip a paused version unless you're already on it or pin it exactly. A paused listing takes no new installs, but existing installs keep working.
- A team inherits its root organization's installs and policy. It may add its own installs, and its own policy can only be stricter.

## Consumption Policy

Your organization's consumption policy decides what your pipelines may use from the ecosystem. It never affects anyone else. Edit it under **Plugins → Security → Policy**. You need `plugin_installs:manage` and a recent re-authentication, and every change is audited. No safety control is plan-gated.

| Setting | Default | Effect |
|---------|---------|--------|
| allowedTiers | Official + Verified | Listings from other tiers can't be installed and don't resolve (PLUGIN_BLOCKED_BY_POLICY) |
| requireApprovalTiers | Community + Unverified | Installing from these tiers needs an approver |
| secretsAllowedTiers | Official + Verified | Other tiers get no secrets, even if their spec declares them (warning PLUGIN_SECRETS_WITHHELD) |
| blockOnAdvisory | critical | Versions with a published advisory at or above this level don't resolve (critical, high or never) |
| officialInstalls | implicit | explicit turns off implicit Official installs, for regulated organizations |
| blockedListings | none | These publisher/name listings never resolve and can't be installed, including Official ones |
| warnFixableHigh | 0 | More fixable High findings than this grade a version's warning as warning instead of info. It never refuses anything |
| shadowing | warn | What happens when a new version of your own plugin would shadow a listing: allow, warn or deny (409 PLUGIN_NAME_SHADOWS) |

## Publisher References & Shadowing

```yaml
plugin: { name: trivy }                                    # own org, parent org, then Official
plugin: { publisher: acme, name: terraform-plan, filter: { version: '^1' } }  # only acme's listing, via your install
plugin: { publisher: pipeline-builder, name: trivy }       # the Official listing, by name
```

- Without a publisher, a reference resolves to your organization's plugin first. For a team, the parent organization's shared plugin comes next, and then the Official listing through your install.
- With a publisher, only that publisher's listing is used, and only through an install. Your own plugins are never considered. Public visibility never reaches other organizations: only listings do.
- Shadowing: if your own plugin has the same name as an Official listing, your plugin wins for references without a publisher. The Plugins page and the pipeline editor flag it, and synth warns `PLUGIN_SHADOWS_LISTING`. Add `publisher: pipeline-builder` to use the listing.
- Pipeline create and update refuse a reference that isn't installed, is blocked by policy or can't resolve. This covers a publisher reference and an unqualified one that falls back to an Official listing. Each step's reason is reported (`PLUGIN_NOT_INSTALLED`, `PLUGIN_BLOCKED_BY_POLICY`, `PLUGIN_UNAVAILABLE`).
- See [Plugin Installing](plugin-installing.md) for approvals, notifications, the API and every error code.

## Reviews & Ratings

Anyone can read reviews on a plugin's public page (**Reviews** tab). Sign in to write one. Each person can write one review per plugin: 1 to 5 stars, with an optional title and Markdown body. You can edit or delete it at any time. Only your display name is shown, never your organization.

- Verified use: the badge appears when your organization ran the plugin successfully in the last 90 days. It never names the organization.
- The score is a Bayesian average: every plugin starts at 3.5 stars, worth 10 votes. Verified-use reviews count fully and other reviews count half. A **Recent versions** score covers the last two minor versions.
- You can't review your own organization's plugins or vote on their reviews (`REVIEW_SELF_PROMOTION`). Service accounts and access keys can't write, vote, report or reply (`HUMAN_SESSION_REQUIRED`).
- Each organization, and each network address, can post 20 new reviews a day. A review is held for moderation if it has more than three links, is part of a burst of unverified reviews, or is reported by several people.
- You can report a review as spam, abuse, off-topic or a security issue. A security report is never posted: the review is hidden, and the publisher and the platform moderators are told privately.
- Publishers can reply once per review (`publishers:manage`). The in-app catalog shows each listing's rating and install count.

## Publishing to the Ecosystem

Setting a plugin to public shares it with your organization and its teams only. To share it with other organizations, publish it to the plugin ecosystem from the **Publisher** page. First claim a publisher handle and accept the publisher terms. Then request a listing for one of your public versions. The system organization reviews every request before anything appears in the directory.

- A version request needs a public version with an SPDX license, a README and a passing vulnerability scan. Its image digest is pinned when you submit, so the version can no longer be re-uploaded, edited or deleted.
- Catalog details (summary, description, links, icon, README) are pre-filled from your package. Accept or edit each one. A live card preview shows how the directory entry will look.
- You can pause or deprecate your own listing or version straight away. Yanks, unpausing, transfers, handle changes and the Verified badge are requests.
- Every plan can publish up to its listings limit: Developer 3, Pro 10, Team 25, Business 50, Enterprise 100. Team, Business and Enterprise publishers can apply for Verified.
- See [Plugin Publishing](plugin-publishing.md) for the full walkthrough.

## Creating Plugins

You can create plugins in several ways:

- Dashboard: on the Plugins page, **Upload Plugin** opens the create dialog on its Upload tab, where you upload a ZIP. **Create Plugin** opens it on the AI Builder tab, where you describe the plugin in plain language. The dialog also has a Wizard tab.
- CLI: `pipeline-manager plugin upload --file ./my-plugin.zip`. The name and version always come from the package's `plugin-spec.yaml`, and the organization from your session. `--public` makes the plugin public (needs `plugins:publish`), and `--dry-run` validates the file without uploading.
- REST API: `POST /api/plugins/upload` with a multipart form containing the ZIP, plus an optional `metadata` part carrying catalog-detail edits.

Before the upload, the dialog's **Catalog details** step reads the package (`POST /api/plugins/inspect`, a dry run that stores nothing) and pre-fills every descriptive field. Each field shows where its value came from (Spec, README, Dockerfile or Generated). Accept or edit each field, or choose **Accept all**.

- Sources, highest priority first: `plugin-spec.yaml`, then `README.md`, then the OCI labels in the plugin's own Dockerfile (`org.opencontainers.image.description`, `.licenses`, `.source`, `.url`, `.documentation`, `.title`). Labels inherited from a base image are never used.
- If there's no summary (the one-line card text), the first sentence of the description is used.
- Only descriptive fields can be edited after upload. Commands, secrets, env, egress, compute type and the other execution fields come from the spec only. To change one, upload a new version.

## Plugin Structure

A plugin is a ZIP containing:

- `plugin-spec.yaml` (required): metadata, commands, secrets, environment and the input contract.
- `Dockerfile`: the step's build environment. A catalog-quality image ends as a non-root user (`USER 1000:1000`) and downloads tools only through checksum-verified, pinned URLs (`fetch-verified`). `plugin validate --lint`, `plugin publish`, AI generation and anonymous submissions refuse a Dockerfile that breaks these rules.
- `README.md` (optional): the long description (up to 64 KB), rendered to sanitized HTML on the plugin page.
- `config.yaml` (optional): sets `buildType` to one of these values:
  - `build_image` (the default): the platform builds the Dockerfile.
  - `prebuilt`: you supply an `image.tar` and no Dockerfile.
  - `metadata_only`: no image, e.g. a manual approval step. This is detected automatically when the ZIP has neither a Dockerfile nor an `image.tar`.

```yaml
name: my-plugin
summary: Build and unit-test a Node.js service
description: Installs dependencies, builds and runs unit tests.
version: 1.0.0
category: language
keywords: [nodejs, build]
license: Apache-2.0
sourceUrl: https://github.com/acme/my-plugin
pluginType: CodeBuildStep
computeType: SMALL
timeout: 15
failureBehavior: fail
secrets:
  - name: MY_TOKEN
    required: true
    description: "API token for the service"
requiredMetadata: [nodeVersion]
metadataTypes:
  nodeVersion: string
network:
  egress: [registry.npmjs.org]
primaryOutputDirectory: output-dir
dockerfile: Dockerfile
installCommands:
  - npm ci
commands:
  - npm run build
env:
  NODE_ENV: production
```

## Spec Fields

| Field | Description |
|-------|-------------|
| name | Plugin identifier used in pipeline definitions: lowercase letters, digits and hyphens, at most 64 characters |
| version | Semantic version (x.y.z, optional -prerelease or +build; an image plugin can't use +build). A new major, a prerelease or an older version never becomes the default automatically |
| summary | One-line card text (up to 160 characters). Defaults to the first sentence of the description |
| description | Human-readable description shown in the catalog |
| category, keywords | Directory category and search keywords (at most 10). A plugin is either security or not, for all its versions (PLUGIN_CATEGORY_LOCKED). A name or keyword that looks like a scanner (e.g. sast, vuln, secret, cve, scan) outside security gets an upload warning |
| license | SPDX license identifier (e.g. Apache-2.0, MIT). Required to publish to the ecosystem |
| homepageUrl, sourceUrl, documentationUrl | Project links: https only, no URL shorteners, no embedded credentials |
| changelog | Release notes for this version (up to 32 KB) |
| icon | A curated icon key, or { key, badge }. Vendor marks are reserved for Official listings and Verified publishers who own the mark |
| pluginType | CodeBuildStep (default), ShellStep or ManualApprovalStep. BuildImage is reserved for the managed toolchain images |
| computeType | CodeBuild size: SMALL (3 GB / 2 vCPU), MEDIUM (7 GB / 4 vCPU), LARGE (15 GB / 8 vCPU) or X2_LARGE (145 GB / 72 vCPU) |
| timeout | Maximum execution time in minutes |
| failureBehavior | What happens on failure: fail, warn or ignore. A security plugin must use fail (FAILURE_BEHAVIOR_NOT_ALLOWED) |
| secrets | Secrets the plugin uses: name, required (boolean), description. Platform-reserved names are refused |
| requiredMetadata, requiredVars | Inputs the pipeline must supply. A pipeline that doesn't supply them is refused at create and at synth |
| metadataTypes, varsTypes | Declared types of those inputs (string, number, boolean). Values of the wrong type are refused too |
| network.egress | Hostnames the step contacts (bare names, one leading *. allowed, at most 50). Shown to consumers and compared in review |
| smokeTest | A command run in the built image to prove the tool works. Without one, automatic security fixes are only ever proposed |
| primaryOutputDirectory | Directory where build artifacts are written |
| dockerfile | Path to the Dockerfile, relative to the plugin root |
| installCommands, commands | Commands run in the install and build phases |
| env, buildArgs | Default environment variables and Docker build args (non-secret values only) |
| policyEnv | Scan threshold floors for env keys: { levels, floor }, { includes } or { atMost }. Each key must be in env, and its default must meet its floor. A step may make the scan stricter, never weaker (SCAN_THRESHOLD_BELOW_FLOOR) |

For how floors work on security plugins, see [Security plugins](plugins/security.md#what-always-fails-covers).

## Versions & Lifecycle

- Deprecate a version (row action **Deprecate version**, or `pipeline-manager plugin deprecate --id <id> --message "…"`). Lookups and synth warn, AI pipeline generation stops choosing it, and organizations whose pipelines use it are notified. It keeps working.
- Yank a version (row action **Yank version**, or `pipeline-manager plugin yank --id <id> --reason "…"`). New resolutions skip it. A pipeline that pins that exact version still gets it, with a warning. Deployed pipelines keep running, because they pull by digest. You can't yank a listed version yourself: request the yank from the Publisher page.
- Deleting a version that a pipeline still uses is refused (`409 PLUGIN_VERSION_IN_USE`). Update the pipeline first: there is no override. A listed version is refused too unless you force the delete, which asks you to confirm your identity again. A version referenced by a pending publish request can't be deleted at all. Deleting the default promotes the next version automatically, and the plugin quota slot is refunded if the delete falls in the same quota period.
- A delete is a soft delete: the version can be restored for 30 days before it is purged. **Delete plugin (all versions)** removes every version of a name at once and skips any version that is in use, frozen or listed. Restore or purge those versions together as one batch.
- Automatic tidying finds versions nobody has used for 90 days and lists them in a digest, each with a **Keep** link. If you turn tidying on, it deactivates those versions and later deletes them. See [Automatic tidying](plugin-publishing.md#automatic-tidying).
- A listed version is frozen: the same version can never point at a different image. To fix a mistake, yank the version and publish a new one.

## Supply Chain & Security

- Every plugin image gets a signed SPDX SBOM and a cosign signature from the platform key. At synth, pipelines are pinned to the verified image digest. An image whose signature doesn't verify is refused (`409 IMAGE_VERIFICATION_FAILED`).
- Images are scanned for vulnerabilities at build (grype over the SBOM) and rescanned on a schedule (daily by default). The plugin shows the scan date and the Critical and High counts as fixable / total. A finding is fixable when a fixed package version is known. These facts also feed compliance rules, along with signed, runAsRoot and the image's packages.
- A build fails if the image can't be scanned (`IMAGE_SCAN_UNAVAILABLE`). It also fails if it has more fixable Critical findings than the platform allows, or Critical findings on the CISA known-exploited list (`PLUGIN_VULN_GATE`, default 0). The failure lists each CVE and the version that fixes it.
- If a rescan finds fixable Critical findings in a version, the version is marked **Flagged by rescan**. Vulnerability state never blocks a pipeline. Instead, pipelines using a flagged version get a `VULN_FLAGGED` warning naming the newest unflagged version they can move to.
- Settings → Organization → Pipelines → Plugin security decides who is told about findings, and whether the platform proposes or publishes a fixed version and rolls it out to your pipelines.
- Download the SBOM from the plugin (`GET /api/plugins/{id}/sbom`), or for a listed version from its public directory page.
- **Reports → Overview → Plugins → Runs** shows how each plugin version behaves when your pipelines run it: runs, success rate and p50/p95 duration.

See [Supply Chain: SBOM, Signature, Provenance](plugins/README.md#supply-chain-sbom-signature-provenance) for the details.

## How Secrets Work

Plugin secrets are resolved at pipeline synth time through AWS Secrets Manager. Each organization stores its secrets in its own AWS account, using this naming convention:

```text
pipeline-builder/{orgId}/{secretName}
```

- Check which secrets a plugin needs: look at the `secrets` field in its spec, or its configuration on the plugin page.
- Create the secrets in AWS Secrets Manager: `aws secretsmanager create-secret --name "pipeline-builder/my-org/SNYK_TOKEN" --secret-string "your-token"`
- Deploy your pipeline. The builder injects each required secret as a `SECRETS_MANAGER`-type environment variable. A secret declared with `required: false` is not injected.
- Listings from tiers outside your policy's `secretsAllowedTiers` get no secrets at all.

> Secrets are scoped by organization ID, so each organization manages its own tokens independently and secrets never cross organizational boundaries.

See [How Secrets Work](plugins/README.md#how-secrets-work) for the full reference.
