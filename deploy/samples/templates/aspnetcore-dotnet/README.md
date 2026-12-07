# ASP.NET Core Template

**Repository:** [Azure-Samples/dotnetcore-docs-hello-world](https://github.com/Azure-Samples/dotnetcore-docs-hello-world)
**Language:** C# / .NET
**Build Tool:** dotnet CLI

## Overview

A golden-path template for a minimal ASP.NET Core (net10.0) hello-world web app. The
pipeline it produces builds with the .NET SDK and runs dependency, container, and
secret scanning — a compact starting point you can extend with test, quality, and
container-packaging stages.

## Prerequisites

This template uses a **GitHub (v1/OAuth) source**. AWS CodePipeline authenticates
that source with an OAuth token stored in AWS Secrets Manager — **even for public
repositories** (there is no anonymous GitHub source). If the token secret is
missing, the deploy fails at pipeline-creation time with:

> Secrets Manager can't find the specified secret. (ResourceNotFoundException)

The source sets **no `token`**, so it reads your organization's own secret:
`pipeline-builder/<orgId>/github-token`, or the repository owner's
`pipeline-builder/<orgId>/github-token/<owner>` when one is stored. The
platform fills in the org id, so instantiating asks for nothing and nothing in
the template body needs editing.

**Store the token secret** at the matching path, once per account/region — the command resolves your org id, checks the token with GitHub and writes `pipeline-builder/<orgId>/github-token` (it never echoes the token):

```bash
gh auth token | pipeline-manager infra store-github-token --region <your-region>
# or run it without a pipe to type the token at a hidden prompt
```

Use a GitHub personal access token with `repo` + `admin:repo_hook` scopes (for a
public repo, `public_repo` + `admin:repo_hook` is sufficient). `<orgId>` is your
organization's id; `store-github-token` resolves it for you.

**Per-owner tokens.** A fine-grained GitHub token is issued for one owner (user or organization), so an org whose repositories span owners can store one per owner: `pipeline-manager infra store-github-token --region <region> --owner <github-owner>` writes `pipeline-builder/<orgId>/github-token/<owner>` (owner lowercased). The GitHub source and DORA lead time use the repository owner's secret when it exists, else the org default `pipeline-builder/<orgId>/github-token`. The runner deploy makes that choice and the deployed pipeline references the chosen secret, so an owner secret added later takes effect on the pipeline's next deploy.

## Using This Template

Templates are not pipelines — they are parameterized starting points. Instantiate
one into concrete pipeline `props`, then create the pipeline from those props (the
normal create path, so compliance and quota still apply):

```bash
# 1. Render the template into concrete pipeline props (creates nothing)
pipeline-manager template instantiate \
  --name aspnetcore-dotnet \
  --project aspnetcore \
  --output pipeline-props.json

# 2. Create (and optionally deploy) the pipeline from those props
pipeline-manager pipeline create --file pipeline-props.json --deploy --region us-east-1
```

Or pick the template from the dashboard's golden-path catalog and fill in the
inputs there.

## Stages

| Stage | Plugins | Purpose |
|-------|---------|---------|
| **BuildAndPackage** | `dotnet` | Restore, build, and publish the application |
| **SecurityScan** | `dotnet-security-scan`, `trivy`, `git-secrets` | NuGet advisory, filesystem/CVE, and secret scanning |

## Pipeline Flow

```
Source -> Synth -> BuildAndPackage -> SecurityScan
```

## Key Configuration

- **`dotnet`** build runs as a **`pre`** step on a **LARGE** CodeBuild compute type
  with a **30-minute** timeout
- **`dotnet-security-scan`** and **`trivy`** (at `TRIVY_SEVERITY` **HIGH,CRITICAL**)
  run as **`pre`** steps with **`warn`** failure behavior (findings do not block the
  pipeline)
- **`git-secrets`** runs as a **`post`** step, also with **`warn`** failure behavior
- Source trigger is **`NONE`** (deploy/run the pipeline manually rather than on push)

## Extending This Template

Common next steps — edit `props.stages` in your own copy, or in the generated props:

- **Tests + coverage** — `dotnet test` with Coverlet thresholds
- **Code quality** — Roslyn analyzers / `dotnet format --verify-no-changes`
- **Container image** — a `docker-build` stage that packages the published output
