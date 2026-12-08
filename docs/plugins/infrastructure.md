---
layout: default
title: Infrastructure Plugins
description: Infrastructure plugins — pipeline utilities (approval gates, S3 cache, raw shell step), plus the managed CDK synth step.
---

# Infrastructure Plugins

Four pipeline utility plugins, plus the CDK synthesis step every pipeline runs.

## CDK Synthesis

`cdk-synth` is not one of the 118 catalog plugins: it is half of the managed pipeline toolchain release (with `pipeline-bootstrap`), built from [`deploy/toolchain/`](https://github.com/Pipeline-Builder-Holdings/pipeline-builder/tree/main/deploy/toolchain).

| Plugin | Purpose | Compute | Secrets | Key Env Vars |
|--------|---------|---------|---------|--------------|
| cdk-synth | Synthesize CDK app to CloudFormation | MEDIUM | None (AWS IAM) | `CDK_DEFAULT_REGION`, `CDK_DEFAULT_ACCOUNT`, `RESOLVED_SYNTH_PLUGIN` |

For CDK deployment plugins (`cdk-deploy`, `cdk-deploy-multi-region`), see [Deploy Plugins](deploy.md).

## Pipeline Utilities

| Plugin | Purpose | Compute | Secrets | Key Env Vars |
|--------|---------|---------|---------|--------------|
| manual-approval | Native CDK approval gate that pauses the pipeline and waits for confirmation in the AWS CodePipeline console | SMALL | None | `APPROVAL_COMMENT` |
| manual-approval-custom | Approval gate that publishes an SNS notification, then polls SSM Parameter Store for the approval response with a configurable timeout (`APPROVAL_TIMEOUT`, seconds, default `3600`) | SMALL | None (AWS IAM) | `APPROVAL_TOPIC_ARN`, `APPROVAL_MESSAGE`, `APPROVAL_TIMEOUT`, `APPROVAL_URL` |
| s3-cache | S3 build cache restore/save with zstd compression; a cache failure warns rather than failing the pipeline | SMALL | None (AWS IAM) | `CACHE_BUCKET`, `CACHE_KEY`, `CACHE_PATHS`, `CACHE_ACTION`, `CACHE_COMPRESSION` |
| shell | Run arbitrary OS install/build commands on a clean Ubuntu 26.10 step (git/curl/jq/wget/tar/zip/apt) — the escape hatch when no language/tool plugin fits. Takes no metadata or env vars: the pipeline step supplies its own `commands`, and anything written to `shell-output/` is the step's output | SMALL | None | None |

## CDK Workflow

```mermaid
flowchart LR
    Synth[cdk-synth] --> CloudAssembly[cdk.out/]
    CloudAssembly --> SelfMutate[Self-Mutation]
    CloudAssembly --> Stages[Pipeline Stages]
```

## Multi-Region Strategies

These strategies apply to the [cdk-deploy-multi-region](deploy.md) plugin. The `CDK_DEPLOY_STRATEGY` env var controls how stacks are deployed across regions:

### Sequential

```mermaid
flowchart LR
    Start([Start]) --> Primary[Deploy Primary Region]
    Primary -->|Success| R2[Deploy Region 2]
    R2 -->|Success| R3[Deploy Region 3]
    R3 -->|Success| Done([Complete])
    Primary -->|Failure| Failed([Failed])
    R2 -->|Failure| Rollback[Destroy stacks in regions already deployed]
    R3 -->|Failure| Rollback
    Rollback --> Failed
```

Deploys to each region one at a time in the order specified by `CDK_REGIONS` (comma-separated). If a deployment fails in any region, subsequent regions are skipped. This is the safest strategy and is recommended for production workloads.

### Parallel

```mermaid
flowchart LR
    Start([Start]) --> Primary[Deploy Primary Region]
    Primary -->|Success| Fork{Fork}
    Fork --> R2[Deploy Region 2]
    Fork --> R3[Deploy Region 3]
    Fork --> R4[Deploy Region N]
    R2 --> Join{Join}
    R3 --> Join
    R4 --> Join
    Join -->|All Succeed| Done([Complete])
    Join -->|Any Failure| Rollback[Destroy stacks in every region that deployed]
    Rollback --> Failed
    Primary -->|Failure| Failed([Failed])
```

Deploys to all regions simultaneously. Faster than sequential but provides less isolation between regions. Best suited for non-production environments or stateless workloads where region-level failures do not cascade.

### Primary Region Canary Pattern

When `CDK_PRIMARY_REGION` is set, the deployment always starts with the primary region first regardless of the chosen strategy. Once the primary region deployment succeeds, the remaining regions proceed according to the selected strategy (sequential or parallel). This allows the primary region to serve as a canary, catching issues before they propagate to all regions.

### Rollback on Failure

When `CDK_ROLLBACK_ON_FAILURE=true` (the default), a failed region deployment triggers a rollback that runs `cdk destroy --force` on the stacks in every region that had already deployed successfully in this run (the primary region included). In sequential mode the failure also stops deployment to subsequent regions; in parallel mode the rollback runs after all in-flight regions finish, and destroys every region that succeeded. A failure in the primary region itself aborts the run before any other region deploys, so there is nothing to roll back. With `CDK_ROLLBACK_ON_FAILURE=false`, successfully deployed regions are left in place. Either way the step fails, and a summary is written to `cdk-output/deployment-summary.json`.
