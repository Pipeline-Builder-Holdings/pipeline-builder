// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The registry-browser deep link built from a plugin's image URI. */

import { describe, it, expect } from '@jest/globals';
import { registryHrefFor } from '../src/components/plugin/plugin-image-uri';

describe('registryHrefFor', () => {
  it('strips a registry host (with a port) and keeps repo + tag', () => {
    expect(registryHrefFor('registry:5000/plugins/lint:1.0.0')).toBe('/dashboard/registry?repo=plugins%2Flint&tag=1.0.0');
    expect(registryHrefFor('registry.example.com/lint:2.1.0')).toBe('/dashboard/registry?repo=lint&tag=2.1.0');
  });

  it('is null for an untagged URI whose only colon is the registry port', () => {
    expect(registryHrefFor('registry:5000/plugins/lint')).toBeNull();
  });

  it('is null for a missing or tagless URI', () => {
    expect(registryHrefFor(undefined)).toBeNull();
    expect(registryHrefFor('lint')).toBeNull();
    expect(registryHrefFor('lint:')).toBeNull();
  });
});
