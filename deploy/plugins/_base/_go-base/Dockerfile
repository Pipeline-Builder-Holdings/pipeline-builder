# Pipeline Builder — Shared Go Base Image
#
# Build target tag: plugin-go-base:1.0
#
# One pinned Go, baked once, shared by every Go plugin (go-compile, go-test,
# golangci-lint, gosec, govulncheck, and the snyk/trivy/sonarcloud Go
# scanners). Replaces the per-plugin goenv installs. SINGLE-VERSION MODEL:
# bump GO_VERSION and rebuild to change — no runtime `goenv install`.

FROM plugin-base:26.10

USER root

RUN apt-retry-install build-essential

# Official Go binary tarball (no goenv), pinned version + per-arch SHA-256
# from https://go.dev/dl/?mode=json.
#
# 1.27.1 -> 1.27.2 (2026-10-10): 1.27.1's stdlib carries GO-2026-6612 and
# GO-2026-6604 (both Critical) plus eight Highs. Every Go plugin inherits this
# toolchain, so the finding was fleet-wide, not per-plugin — and it is the same
# toolchain bump the api/plugin and api/image-registry images needed.
#
# 1.27.2 -> 1.27.3: routine, taking the newest patch on the line.
#
# 1.27.3 -> 1.27.4 (2026-11-13): routine, newest patch on the line. The three
# GO_IMAGE pins inside this tree (docker-lint, cloudformation, k6) moved with it;
# api/plugin and api/image-registry are service images and move with a service
# release.
#
# 1.27.4 -> 1.27.5 (2026-12-11): 1.27.4's stdlib carries GO-2026-7052
# (net/http/internal/http2: ReverseProxy trailer CPU exhaustion) and
# GO-2026-7038 (encoding/json: unbounded memory from decode errors), both fixed
# in go1.27.5. govulncheck flagged them in any Go code that reaches net/http or
# encoding/json, so the gin-golang sample failed fleet-wide. Every GO_IMAGE pin
# (_trivy-base, docker-lint, cloudformation, k6, azure-/gcloud-/helm-/kubectl-deploy,
# api/plugin, api/image-registry) moved with it.
#
# The places Go is pinned move TOGETHER and are meant to stay equal — here, plus
# every GO_IMAGE (api/plugin, api/image-registry and the plugin builder stages). They are
# separate pins because one is a tarball and the rest are images, not because they
# may differ. 1.26.x is the other supported line if a 1.26 pin is ever
# wanted. GOPATH (module cache + `go install`
# target) is owned by the plugin user so builds and `go install` work non-root.
ARG GO_VERSION=1.27.5
ARG GO_SHA256_AMD64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
ARG GO_SHA256_ARM64=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
ENV GO_HOME=/opt/go-sdk
ENV GOPATH=/opt/go
RUN set -eux; \
    case "$(dpkg --print-architecture)" in \
      amd64) arch=amd64; sum="${GO_SHA256_AMD64}" ;; \
      arm64) arch=arm64; sum="${GO_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac; \
    fetch-verified "https://go.dev/dl/go${GO_VERSION}.linux-${arch}.tar.gz" "$sum" /tmp/go.tar.gz; \
    mkdir -p "${GO_HOME}"; \
    tar -xzf /tmp/go.tar.gz -C "${GO_HOME}" --strip-components=1; \
    rm -f /tmp/go.tar.gz; \
    test -x "${GO_HOME}/bin/go"; \
    install -d -o 1000 -g 1000 "${GOPATH}" "${GOPATH}/bin"

ENV PATH="${GO_HOME}/bin:${GOPATH}/bin:${PATH}"
ENV GO_VERSION=${GO_VERSION}

RUN go version

WORKDIR /app
USER 1000:1000
CMD ["bash"]
