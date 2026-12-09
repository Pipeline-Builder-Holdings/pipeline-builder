# docker-build

Docker image build and push plugin supporting the platform image registry, ECR, DockerHub, and custom registries with multi-stage builds, caching and a trivy scan of the built image using AWS CDK CodeBuildStep

**Version:** 1.1.5  
**Category:** artifact  
**Plugin Type:** CodeBuildStep  
**Compute:** MEDIUM  
**Timeout:** 15 minutes  
**Failure Behavior:** fail  

## Keywords

`container`, `docker`, `build`, `multi-stage`

## Requirements

- AWS CLI configured with appropriate permissions
- 2 optional secret(s) for additional features (see [Secrets](#secrets) below)

## Where the image goes

By default (`REGISTRY_TYPE=platform`) the image is pushed to the platform's own image registry, the one your pipeline's plugin images come from. You don't set up a registry or credentials:

- The image is named `<platform registry>/<your org's namespace>/apps/<IMAGE_NAME>:<IMAGE_TAG>`. `IMAGE_NAME` is a repository path such as `my-app` or `team/my-app`: lowercase, with no registry host.
- The step logs in with your org's `registry-push` key, which `pipeline-manager infra store-token --scope registry:push` stores in your AWS account. Account setup stores it already, because your pipelines pull plugin images with it.
- The registry keeps an image that carries a floating tag such as `latest`. Other builds are removed 30 days after they were pushed, and pushes count toward your organization's storage quota.

To push somewhere else, set `REGISTRY_TYPE` to `ecr`, `dockerhub` or `custom` and give the step that registry's settings and secrets. Set it to `none` to build and scan without pushing.

## Secrets

| Name | Required | Description |
|------|----------|-------------|
| `DOCKER_USERNAME` | No | Docker registry username |
| `DOCKER_PASSWORD` | No | Docker registry password |

### Setting Up Secrets

Secrets are injected at build time via AWS CodeBuild environment variables backed by AWS Secrets Manager.

**Step 1: Store secrets in AWS Secrets Manager**

```bash
aws secretsmanager create-secret --name "DOCKER_USERNAME" --secret-string "<your-value>"
aws secretsmanager create-secret --name "DOCKER_PASSWORD" --secret-string "<your-value>"
```

**Step 2: Reference secrets in your pipeline configuration**

When configuring this plugin in your pipeline, map each secret to the corresponding AWS Secrets Manager ARN:

```json
{
  "secrets": {
    "DOCKER_USERNAME": "arn:aws:secretsmanager:<region>:<account>:secret:DOCKER_USERNAME",
    "DOCKER_PASSWORD": "arn:aws:secretsmanager:<region>:<account>:secret:DOCKER_PASSWORD"
  }
}
```

**Step 3: IAM permissions**

Ensure the CodeBuild service role has `secretsmanager:GetSecretValue` permission for the referenced secrets.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `DOCKERFILE_PATH` | `Dockerfile` | Path to the Dockerfile |
| `DOCKER_CONTEXT` | `.` | Docker build context directory |
| `DOCKER_BUILD_ARGS` | _none_ | Space-separated build arguments (e.g., `KEY=VALUE`) |
| `DOCKER_TARGET` | _none_ | Target build stage for multi-stage builds |
| `DOCKER_CACHE_FROM` | _none_ | External cache source for the build |
| `REGISTRY_TYPE` | `platform` | Registry type (`platform`, `ecr`, `dockerhub`, `custom`, or `none`; see [Where the image goes](#where-the-image-goes)). Case, `_` and `-` are ignored, so `DOCKER_HUB` means `dockerhub`. Any other value fails the step before the build, and so does a pushing type without its credentials (see [Secrets](#secrets)). |
| `IMAGE_NAME` | _none_ | Name for the container image |
| `IMAGE_TAG` | `latest` | Tag for the container image |
| `IMAGE_SCAN` | `true` | Scan the built image with trivy before pushing (`false` skips). |
| `IMAGE_SCAN_SEVERITY` | `HIGH,CRITICAL` | Severities printed in the build log (the JSON/SARIF reports carry every finding). |
| `IMAGE_SCAN_FAIL_ON` | _none_ | Severities that fail the step (and skip the push). Empty = report-only. |
| `IMAGE_SCAN_IGNORE_UNFIXED` | `false` | `true` ignores findings with no fix when applying `IMAGE_SCAN_FAIL_ON`. |
| `PB_UPLOAD_SECURITY_REPORTS` | `false` | `true` uploads the SARIF report to the platform (needs the org's `reporting:ingest` key: `pipeline-manager infra store-token --scope reporting:ingest`). |

## Image scan

The built image is scanned with trivy (the same pinned binary as the `trivy` plugin) **before** it is pushed. Reports land in `docker-output/security/` as `trivy-image.json` and `trivy-image.sarif`. Findings are **report-only by default**; set `IMAGE_SCAN_FAIL_ON` to fail the step (and skip the push) on findings at those severities. A scan that cannot run fails the step — an unscanned image is not a clean one. The scan needs egress to the trivy DB (`mirror.gcr.io` / `ghcr.io`).

## Output

Primary output directory: `docker-output`

## Usage

This plugin runs as an AWS CDK `CodeBuildStep` within the Pipeline Builder platform. Add it as a step in your pipeline configuration:

```json
{
  "name": "docker-build",
  "plugin": "docker-build",
  "env": {
    "DOCKERFILE_PATH": "Dockerfile",
    "DOCKER_CONTEXT": ".",
    "DOCKER_BUILD_ARGS": "<your-docker_build_args>",
    "DOCKER_TARGET": "<your-docker_target>",
    "DOCKER_CACHE_FROM": "<your-docker_cache_from>",
    "REGISTRY_TYPE": "platform",
    "IMAGE_NAME": "<your-image_name>",
    "IMAGE_TAG": "latest"
  }
}
```

## Files

| File | Description |
|------|-------------|
| `plugin-spec.yaml` | Plugin configuration and build commands |
| `Dockerfile` | Container image definition |
| `plugin.zip` | Packaged plugin archive |
| `README.md` | This documentation file |
