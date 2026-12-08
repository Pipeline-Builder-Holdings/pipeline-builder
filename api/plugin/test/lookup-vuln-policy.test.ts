// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * helpers/lookup-vuln-policy — `ownedPipeline`, the ownership check every
 * pipeline-scoped vulnerability call starts with.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

const dialect = new PgDialect();
let queries: Array<{ sql: string; params: unknown[] }> = [];
let rows: Array<{ id: string; pipeline_name: string | null }> = [];

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  withTenantTx: async (fn: (tx: unknown) => unknown) => fn({}),
  executeRows: async (_tx: unknown, q: SQL) => {
    queries.push(dialect.sqlToQuery(q));
    return rows;
  },
}));
jest.unstable_mockModule('../src/services/ecosystem/installs-store.js', () => ({ listingSource: {} }));

const { ownedPipeline } = await import('../src/helpers/lookup-vuln-policy.js');

const ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

beforeEach(() => {
  queries = [];
  rows = [];
});

describe('ownedPipeline', () => {
  it('matches an id given in upper case (Postgres renders a uuid in lower case)', async () => {
    rows = [{ id: ID, pipeline_name: 'web' }];
    expect(await ownedPipeline('Acme', ID.toUpperCase())).toEqual({ id: ID, name: 'web' });
    expect(queries[0]!.params).toEqual([ID, 'acme']);
  });

  it('never queries for something that is not a uuid', async () => {
    expect(await ownedPipeline('acme', "x' OR 1=1 --")).toBeNull();
    expect(queries).toHaveLength(0);
  });
});
