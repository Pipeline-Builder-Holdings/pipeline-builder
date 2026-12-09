// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * npm provenance as the self-upgrade job checks it (src/upgrade/provenance.ts):
 * the release must carry `dist.attestations` on the registry, and its SLSA
 * provenance statement must name this repository's release workflow and the
 * exact tarball. (The registry signature is checked separately; a full
 * Sigstore chain is not — see the module doc.)
 */

import { describe, expect, it } from '@jest/globals';
import { attestationsDoc, attestationsUrl, distFor, sha512hex, type ProvenanceOver } from './helpers/upgrade-fixtures.js';
import { attestationsUrlOf, checkProvenance } from '../src/upgrade/provenance.js';

const V = '6.5.26';
const TARBALL = Buffer.from('the release tarball');
const check = (over: ProvenanceOver = {}, doc: unknown = attestationsDoc(V, TARBALL, over)) =>
  checkProvenance(doc, { version: V, tarballSha512Hex: sha512hex(TARBALL) });

describe('attestationsUrlOf', () => {
  it("takes the registry's attestations URL from dist", () => {
    expect(attestationsUrlOf(distFor(V, TARBALL), V)).toBe(attestationsUrl(V));
  });

  it('is null (missing attestation) when the release has none, or names another host / version', () => {
    expect(attestationsUrlOf(distFor(V, TARBALL, { attestations: false }), V)).toBeNull();
    expect(attestationsUrlOf({ attestations: { url: 'https://evil.example/-/npm/v1/attestations/@pipeline-builder%2fpipeline-manager@6.5.26' } }, V)).toBeNull();
    expect(attestationsUrlOf({ attestations: { url: 'http://registry.npmjs.org/-/npm/v1/attestations/@pipeline-builder%2fpipeline-manager@6.5.26' } }, V)).toBeNull();
    expect(attestationsUrlOf({ attestations: { url: attestationsUrl('6.5.25') } }, V)).toBeNull();
    expect(attestationsUrlOf({ attestations: 'x' }, V)).toBeNull();
    expect(attestationsUrlOf(undefined, V)).toBeNull();
  });
});

describe('checkProvenance', () => {
  it('accepts the SLSA statement of this repo\'s release workflow over this exact tarball', () => {
    expect(check()).toEqual({ ok: true });
  });

  it('accepts the scope written un-encoded in the subject name', () => {
    expect(check({ subjectName: `pkg:npm/@pipeline-builder/pipeline-manager@${V}` })).toEqual({ ok: true });
  });

  it.each<[string, ProvenanceOver, RegExp]>([
    ['another repository (a fork publishing under a stolen token)', { repository: 'https://github.com/someone/pipeline-builder' }, /repository/],
    ['another workflow in the right repository', { path: '.github/workflows/test.yml' }, /workflow/],
    ['a digest that is not this tarball', { digest: sha512hex(Buffer.from('another tarball')) }, /digest/],
    ['another package or version as the subject', { subjectName: 'pkg:npm/%40pipeline-builder/pipeline-manager@6.5.25' }, /subject/],
    ['a non-GitHub-Actions build type', { buildType: 'https://example.com/local-build' }, /build type/],
    ['a payload that is not an in-toto statement', { payloadType: 'text/plain' }, /SLSA provenance/],
    ['another statement type', { statementType: 'https://example.com/Statement' }, /statement/],
  ])('rejects %s', (_label, over, why) => {
    const r = check(over);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(why);
  });

  it('rejects a document with no SLSA provenance attestation at all, or garbage', () => {
    const doc = attestationsDoc(V, TARBALL) as { attestations: unknown[] };
    expect(check({}, { attestations: [doc.attestations[0]] }).ok).toBe(false);
    expect(check({}, { attestations: [] }).ok).toBe(false);
    expect(check({}, null).ok).toBe(false);
    const garbled = { attestations: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payloadType: 'application/vnd.in-toto+json', payload: '%%%not-base64-json' } } }] };
    expect(check({}, garbled).ok).toBe(false);
  });
});
