// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * npm provenance, as the self-upgrade job checks it. A release of
 * {@link SELF_UPGRADE_PACKAGE} is installed only when the registry lists a
 * provenance attestation for that exact version (`dist.attestations`, served
 * from registry.npmjs.org) whose in-toto SLSA v1 statement says:
 *
 * - its subject is `pkg:npm/@pipeline-builder/pipeline-manager@<version>` with
 *   the sha512 of the tarball the job downloaded (and integrity-checked);
 * - it was built by GitHub Actions from {@link SELF_UPGRADE_PROVENANCE_REPO},
 *   workflow {@link SELF_UPGRADE_PROVENANCE_WORKFLOW}.
 *
 * What this is NOT: a Sigstore verification. The DSSE envelope's signature,
 * its Fulcio certificate chain and the Rekor inclusion proof are not checked.
 * The trust is the registry's ECDSA signature over the release (checked
 * separately, npm-verify.ts) plus the registry having accepted this attestation
 * at publish time (npm verifies the Sigstore bundle against the OIDC identity
 * before it stores one), pinned here to the repository and workflow.
 */

import {
  SELF_UPGRADE_PACKAGE, SELF_UPGRADE_PROVENANCE_REPO, SELF_UPGRADE_PROVENANCE_WORKFLOW,
} from '@pipeline-builder/api-core/pipeline-runners';

export const SLSA_PROVENANCE_V1 = 'https://slsa.dev/provenance/v1';
export const IN_TOTO_STATEMENT_V1 = 'https://in-toto.io/Statement/v1';
export const IN_TOTO_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
export const GITHUB_ACTIONS_BUILD_TYPE = 'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1';

const ATTESTATIONS_PREFIX = 'https://registry.npmjs.org/-/npm/v1/attestations/';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined);

/**
 * The attestations URL of a packument version's `dist`, or null when the
 * release has none — or names anything but registry.npmjs.org's attestations
 * endpoint for exactly this package and version.
 */
export function attestationsUrlOf(dist: unknown, version: string): string | null {
  const url = obj(obj(dist)?.attestations)?.url;
  if (typeof url !== 'string') return null;
  const encoded = `${ATTESTATIONS_PREFIX}${SELF_UPGRADE_PACKAGE.replace('/', '%2f')}@${version}`;
  const plain = `${ATTESTATIONS_PREFIX}${SELF_UPGRADE_PACKAGE}@${version}`;
  return url === encoded || url === plain || url.toLowerCase() === encoded.toLowerCase() ? url : null;
}

export type ProvenanceVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Checks the registry's attestations document (the body of
 * {@link attestationsUrlOf}) for `version`, whose tarball hashes to
 * `tarballSha512Hex`.
 */
export function checkProvenance(doc: unknown, want: { version: string; tarballSha512Hex: string }): ProvenanceVerdict {
  const fail = (reason: string): ProvenanceVerdict => ({ ok: false, reason });
  const list = obj(doc)?.attestations;
  if (!Array.isArray(list)) return fail('the attestations document lists none');
  const att = list.map(obj).find((a) => a?.predicateType === SLSA_PROVENANCE_V1);
  const envelope = obj(obj(att?.bundle)?.dsseEnvelope);
  if (!envelope || envelope.payloadType !== IN_TOTO_PAYLOAD_TYPE || typeof envelope.payload !== 'string') {
    return fail('the release has no SLSA provenance attestation');
  }
  let statement: Obj | undefined;
  try {
    statement = obj(JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8')));
  } catch {
    statement = undefined;
  }
  if (!statement) return fail('the provenance payload is not JSON');
  if (statement._type !== IN_TOTO_STATEMENT_V1 || statement.predicateType !== SLSA_PROVENANCE_V1) {
    return fail('the provenance payload is not an in-toto SLSA v1 statement');
  }
  const purl = `pkg:npm/${SELF_UPGRADE_PACKAGE}@${want.version}`;
  const subjects = Array.isArray(statement.subject) ? statement.subject.map(obj) : [];
  const subject = subjects.find((s) => {
    if (typeof s?.name !== 'string') return false;
    try { return decodeURIComponent(s.name) === purl; } catch { return false; }
  });
  if (!subject) return fail(`the provenance subject is not ${purl}`);
  const digest = obj(subject.digest)?.sha512;
  if (typeof digest !== 'string' || digest.toLowerCase() !== want.tarballSha512Hex.toLowerCase()) {
    return fail('the provenance subject digest is not the downloaded tarball\'s sha512');
  }
  const build = obj(obj(statement.predicate)?.buildDefinition);
  if (build?.buildType !== GITHUB_ACTIONS_BUILD_TYPE) return fail('the provenance build type is not a GitHub Actions workflow');
  const workflow = obj(obj(build.externalParameters)?.workflow);
  if (workflow?.repository !== SELF_UPGRADE_PROVENANCE_REPO) {
    return fail(`the provenance repository is not ${SELF_UPGRADE_PROVENANCE_REPO}`);
  }
  if (workflow.path !== SELF_UPGRADE_PROVENANCE_WORKFLOW) {
    return fail(`the provenance workflow is not ${SELF_UPGRADE_PROVENANCE_WORKFLOW}`);
  }
  return { ok: true };
}
