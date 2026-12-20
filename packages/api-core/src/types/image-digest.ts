// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An image digest as the platform stores and signs it. `pipeline-runners`
 * keeps its own copy (`DEPLOY_IMAGE_DIGEST_PATTERN`): that module imports
 * nothing, so the runner Lambda bundle stays one self-contained file.
 */
export const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
