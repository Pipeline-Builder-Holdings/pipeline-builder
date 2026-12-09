---
layout: default
title: Artifact & Registry Plugins
description: 16 artifact & registry plugins — package publishing, container image push, and binary compilation.
---

# Artifact & Registry Plugins

Build container images, push to registries, and publish packages.

```mermaid
flowchart LR
    Build[Build Artifact] --> ContainerImg{Container Image?}
    ContainerImg -->|Yes| DockerBuild[docker-build]
    ContainerImg -->|No| PkgPublish[Package Publish]
    ContainerImg -->|Helm| HelmPkg[helm-push]

    DockerBuild --> Registry{Registry}
    Registry --> ecr-push
    Registry --> ghcr-push
    Registry --> gar-push
    Registry --> acr-push
    Registry --> jfrog-push

    PkgPublish --> npm-publish
    PkgPublish --> pypi-publish
    PkgPublish --> maven-publish
    PkgPublish --> nuget-publish
    PkgPublish --> cargo-publish
    PkgPublish --> gem-publish

    ContainerImg -->|Binary| BinaryBuild[Binary Compile]
    BinaryBuild --> go-compile
    BinaryBuild --> cargo-release
    BinaryBuild --> nodejs-bundle
```

## Container Build

| Plugin | Compute | Secrets | Key Env Vars |
|--------|---------|---------|--------------|
| docker-build | MEDIUM | Platform registry (default): none, it uses the org's `registry-push` key / ECR: IAM role / DockerHub: `DOCKER_USERNAME`, `DOCKER_PASSWORD` / custom: `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` (all optional) | `DOCKERFILE_PATH`, `DOCKER_CONTEXT`, `REGISTRY_TYPE`, `IMAGE_NAME`, `IMAGE_TAG` |

`docker-build` handles login, build, and push (`REGISTRY_TYPE`). By default (`platform`) it pushes to the platform's own image registry as `<org namespace>/apps/<IMAGE_NAME>`, logging in with the org's `registry-push` key, so no registry or credentials need setting up. The registry keeps an image tagged `latest` (or another floating tag) and removes other builds after 30 days. It also pushes to ECR, DockerHub and custom registries. It supports multi-stage targets (`DOCKER_TARGET`), build-arg injection (`DOCKER_BUILD_ARGS`), and layer caching (`DOCKER_CACHE_FROM`), and can run build-only without pushing via `REGISTRY_TYPE=none`. `REGISTRY_TYPE` ignores case, `_` and `-` (`DOCKER_HUB` is `dockerhub`). An unknown type, or `ecr`/`dockerhub`/`custom` without the registry or credentials it needs, fails the step before the build rather than at `docker push`. Built image metadata is written to `docker-output/`.

Before pushing, `docker-build` and `ecr-push` scan the built image with trivy (`IMAGE_SCAN`, default `true`; `IMAGE_SCAN_SEVERITY`, default `HIGH,CRITICAL`). The scan is report-only unless `IMAGE_SCAN_FAIL_ON` names a severity threshold (for example `CRITICAL`), in which case findings at that level stop the push; `IMAGE_SCAN_IGNORE_UNFIXED=true` skips findings with no fix. JSON and SARIF reports are written to `docker-output/security/` (`registry-output/security/` for `ecr-push`), and `PB_UPLOAD_SECURITY_REPORTS=true` uploads the SARIF to the platform.

## Container Registries

| Plugin | Registry | Compute | Secrets | Key Env Vars |
|--------|----------|---------|---------|--------------|
| ecr-push | Amazon ECR | MEDIUM | None (AWS IAM) | `ECR_REPOSITORY`, `IMAGE_TAG`, `AWS_REGION` |
| ghcr-push | GitHub | MEDIUM | `GITHUB_TOKEN` | `GITHUB_OWNER`, `IMAGE_NAME`, `IMAGE_TAG` |
| gar-push | Google | MEDIUM | `GOOGLE_APPLICATION_CREDENTIALS` | `GAR_LOCATION`, `GAR_PROJECT`, `GAR_REPOSITORY` |
| acr-push | Azure | MEDIUM | `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID` | `ACR_REGISTRY`, `IMAGE_NAME` |
| jfrog-push | JFrog | MEDIUM | `JFROG_TOKEN` | `JFROG_URL`, `JFROG_REPO`, `IMAGE_NAME` |

## Package Publishing

| Plugin | Registry | Compute | Secrets | Key Env Vars |
|--------|----------|---------|---------|--------------|
| npm-publish | npmjs.com | SMALL | `NPM_TOKEN` | `NPM_DRY_RUN`, `NPM_TAG`, `NPM_ACCESS` |
| pypi-publish | PyPI | SMALL | `TWINE_PASSWORD` | `PYPI_REPOSITORY`, `TWINE_USERNAME` |
| maven-publish | Maven Central | SMALL | `OSSRH_USERNAME`, `OSSRH_PASSWORD`; `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` (optional) | `MAVEN_REPOSITORY_URL` |
| nuget-publish | NuGet Gallery | SMALL | `NUGET_API_KEY` | `NUGET_SOURCE` |
| cargo-publish | crates.io | SMALL | `CARGO_REGISTRY_TOKEN` | `CARGO_DRY_RUN` |
| gem-publish | RubyGems | SMALL | `GEM_HOST_API_KEY` | `GEM_DRY_RUN` |

## Binary Compilation

| Plugin | Language | Compute | Secrets | Key Env Vars |
|--------|----------|---------|---------|--------------|
| go-compile | Go | MEDIUM | None | `CGO_ENABLED`, `GOOS`, `GOARCH` |
| cargo-release | Rust | MEDIUM | None | `CARGO_PROFILE`, `TARGET` |
| nodejs-bundle | Node.js | MEDIUM | None | `BUILD_SCRIPT` |

## Helm Charts

`helm-push` supports OCI registries only (`HELM_REGISTRY_TYPE=oci`, pushed with helm's native `helm push`); the former `chartmuseum` type was removed in 1.1.0.

| Plugin | Registry | Compute | Secrets | Key Env Vars |
|--------|----------|---------|---------|--------------|
| helm-push | OCI | SMALL | None | `HELM_REGISTRY`, `HELM_REGISTRY_TYPE`, `HELM_CHART_PATH`, `CHART_VERSION` |
