---
layout: default
title: Registry
---

<!--
Copyright 2026 Pipeline Builder Contributors
SPDX-License-Identifier: Apache-2.0
-->

# Registry

## Overview

The Registry page (Platform → Registry) browses the platform's Docker registry: repositories, tags and manifests. Repositories are namespaced: `system/*` holds the platform's own images, including the Official plugin builds; `library/*` holds shared base images; `org-<orgId>/*` holds each organization's private builds; and `public/<publisher>/<name>` holds the images of plugins listed in the public plugin directory.

> The page needs `registry:read`, which only the system organization can hold (the Platform Operator and Platform Observer roles carry it). A holder who is not a superadmin sees `system/*`, `library/*` and `public/*`, never an organization's `org-*` repositories. Copying a tag needs `registry:write` (the Registry Operator role). Deleting tags and running GC need `registry:purge`, which only a superadmin holds. Org members see their own org's plugins on the Plugins page; they don't need the raw registry view.
>
> The repository list is filled to the page size even when most of a `_catalog` page belongs to other organizations (or is empty, with `nonEmpty=true`): the service reads up to 5 registry pages per request, then returns what it has with a `next` cursor.

## The public/* namespace

When the system org approves a plugin version for the public directory, image-registry copies that exact digest (manifest and layers, never the old signature) from the publisher's private repository into `public/<publisher>/<name>`, signs it fresh with the platform key, and attaches the SBOM as a signed attestation. The signature carries two signed annotations: the trust tier (`pb.trust`: official, verified, community or unverified) and the publisher handle (`pb.publisher`). Lookup verifies them, so a tier edited in the database without a re-sign is caught.

- Every signed-in identity may pull from `public/*`. Nobody may push, retag or delete there through the registry API, not even a superadmin. Only image-registry's internal publication routes, called by the plugin service, write it.
- Listed versions are immutable: the same version can never point at a different digest. A mistake is fixed by yanking the version and publishing a new one.
- Yank removes the version tag only. Pipelines pull by digest, so an existing pipeline keeps working; new resolutions stop picking the version.
- A tier change, suspension or ownership transfer re-signs the image with new annotations; the image itself is unchanged.
- Garbage collection never removes `public/*` images by age alone. A digest is deleted only when it was yanked more than 180 days ago (`ECOSYSTEM_PUBLIC_IMAGE_GC_DAYS`) and no pipeline's step manifest still references it.
- Storage in `public/*` counts toward the publishing org's registry usage.

> Copy and Delete refuse `public/*` targets. Publishing, yanking and re-signing go through the plugin service, never by hand.

## Browsing

The left pane groups repositories by namespace (`system` first, then the rest alphabetically). Click a repository to load its tag list in the middle pane; click a tag to load its manifest detail on the right. Use the filter input to search across all namespaces; matching groups stay open.

Multi-arch images carry a "multi-arch" badge. Clicking the tag loads the OCI image index, and the right pane lists each platform manifest to drill into. The URL encodes the selection (`?repo=…&tag=…&platform=linux/amd64`), so refresh, back and forward all work.

## Pull an image

To pull a plugin image with Docker, sign in to the registry with an [access key](authentication.md#access-keys-opaque-verified-by-exchange), then pull by repository and tag or digest. The registry is served on the console's host unless your operator set another (`IMAGE_REGISTRY_PULL_HOST`).

```bash
docker login <registry-host> -u <anything> -p <your access key>
docker pull <registry-host>/org-<orgId>/<name>:<tag>
```

- **`system/*`, `library/*` and `public/*`** can be pulled by any signed-in identity.
- **`org-<orgId>/*`** can be pulled only by that organization's members (and a superadmin).
- **An account that signs in with an authenticator code** must use an access key here: Docker's Basic auth has nowhere to carry the code.
- **A CI job that only moves images** should hold a key scoped to `registry:push`, which pulls and pushes inside its own organization's namespace and does nothing else (see [Scoped keys](authentication.md#scoped-keys--one-capability-no-roles)).

## Copy tag (promotion)

Use a tag's Copy action to promote an org build into the system catalog, or to copy an image into another repository. Source and target are both `<repo>:<ref>`. The Copy tag dialog takes the source from the clicked row; for an `org-*` source it suggests `system/<name>` as the target repository, and the target ref starts as the source ref. You can change either.

> Warning: Promoting to `system/*` makes the image visible to every authenticated user, so the dialog asks you to type PROMOTE to confirm. The copy is audited as `registry.image.copy` with `isPromotionToSystem: true`.

- Copy needs an MFA-grade session. A holder who is not a superadmin can write only to `system/*`.
- If the target already exists pointing at a different digest, the dialog shows the conflict; confirm "Overwrite" to replace it.
- If a source layer is missing, the dialog shows the missing digest and you can retry.
- Multi-arch images copy every platform manifest and every unique blob in one operation.

## Delete tag

The registry deletes manifests by digest, not by tag. The confirm dialog resolves the tag to its digest, then scans up to 50 other tags in the same repository for ones that share it.

- Deleting a tag that other tags share is refused. The dialog then offers to delete the digest, which removes all of those tags.
- A per-architecture image still listed by a tagged multi-arch index is refused; delete that tag instead.
- An image a pipeline still references is refused, whoever asks.
- Delete needs `registry:purge`, an MFA-grade session, and proof you are at the keyboard now:
  - deleting a tag or digest needs a sign-in from the last 15 minutes (`401 REAUTH_REQUIRED` otherwise; sign in again). Not a step-up, because a bulk delete issues one delete per digest;
  - deleting a whole repository needs a step-up (the re-verify dialog), as does a real (not dry-run) GC run (`POST /api/admin/gc`). A dry run needs neither.

Deletes are audited as `registry.image.delete` with the resolved digest.

> Blob layers stay on disk until the registry's own garbage collector runs. Every deploy runs it weekly as the `registry-blob-gc` job; see [Deploy operations](deploy-operations.md#registry-blob-garbage-collection).
