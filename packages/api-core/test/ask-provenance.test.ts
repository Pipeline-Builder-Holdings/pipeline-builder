// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `proposable` is the gate on the one request header a client may use to
 * influence an audit event, so these tests assert the REFUSAL as hard as the
 * acceptance: exactly one value passes, anything else fails the request BEFORE
 * the handler runs (so no write can land with its provenance thrown away), and
 * a request that says nothing is untouched.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { ASK_PROVENANCE_REFUSED_COUNTER, markVerifiedProposal, proposable, withProposalProvenance } from '../src/middleware/ask-provenance.js';
import { verifiedProposalHeaders } from '../src/testing/ask-proposals.js';
import { ASK_AGENT_PROPOSER, ASK_PROPOSED_BY_HEADER } from '../src/types/ask-proposals.js';
import { resetCounterEmitter, setCounterEmitter } from '../src/utils/metric-emitter.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const counted = jest.fn<(name: string, labels?: Record<string, string>, value?: number) => void>();

function run(headerValue?: unknown): { next: jest.Mock; status: jest.Mock; json: jest.Mock } {
  const next = jest.fn();
  const json = jest.fn();
  const status = jest.fn(() => ({ json })) as any;
  const req = {
    method: 'PUT',
    headers: headerValue === undefined ? {} : { [ASK_PROPOSED_BY_HEADER]: headerValue },
  } as any;
  proposable(req, { status, json, headersSent: false } as any, next as any);
  return { next, status, json };
}

describe('proposable', () => {
  beforeEach(() => setCounterEmitter(counted));
  afterEach(() => resetCounterEmitter());

  it('lets an ordinary request through untouched', () => {
    const { next, status } = run();
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
    expect(counted).not.toHaveBeenCalled();
  });

  it('refuses the agent marker on its own: the claim needs the signed proposal token', () => {
    const { next, status, json } = run(ASK_AGENT_PROPOSER);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(400);
    expect((json.mock.calls[0][0] as any).code).toBe('PROPOSAL_UNVERIFIED');
    expect(counted).toHaveBeenCalledWith(ASK_PROVENANCE_REFUSED_COUNTER, { method: 'PUT', reason: 'missing' }, 1);
  });

  it('REFUSES any other proposer with a 400, before the handler runs', () => {
    const { next, status, json } = run('the-admin');
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(400);
    const body = json.mock.calls[0][0] as any;
    expect(body.success).toBe(false);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.message).toContain(ASK_PROPOSED_BY_HEADER);
  });

  it('never echoes the rejected value back to the caller', () => {
    const { json } = run('<img src=x onerror=alert(1)>');
    expect(JSON.stringify(json.mock.calls[0][0])).not.toContain('onerror');
  });

  it('counts the refusal — a foreign proposer is a signal, not a shrug', () => {
    run('ask-agent-2');
    expect(counted).toHaveBeenCalledWith(ASK_PROVENANCE_REFUSED_COUNTER, { method: 'PUT', reason: 'foreign_proposer' }, 1);
  });

  it('refuses a near-miss: case, whitespace and prefixes are not the constant', () => {
    for (const forged of ['Ask-Agent', ' ask-agent', 'ask-agent ', 'askagent']) {
      const { next, status } = run(forged);
      expect(next).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(400);
    }
  });
});

describe('withProposalProvenance', () => {
  const handlerDetails = { fields: ['digestMode'], proposedBy: 'the-admin', proposalId: 'typed-by-hand' };

  it('records nothing for headers the gate did not verify, whatever they say', () => {
    const headers = { [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER };
    expect(withProposalProvenance(headers, { fields: ['digestMode'] })).toEqual({ fields: ['digestMode'] });
    expect(withProposalProvenance(undefined)).toEqual({});
  });

  it('applies the verified proposer and proposal id LAST, over any handler key of the same name, without mutating it', () => {
    const headers = {};
    markVerifiedProposal(headers, 'd-7');
    const before = { ...handlerDetails };
    const out = withProposalProvenance(headers, handlerDetails);
    expect(out).toEqual({ fields: ['digestMode'], proposedBy: 'ask-agent', proposalId: 'd-7' });
    expect(out).not.toBe(handlerDetails);
    expect(handlerDetails).toEqual(before);
  });

  it('the testing stand-in for the gate leaves exactly what a verified apply leaves', () => {
    const headers = verifiedProposalHeaders('d-9');
    expect(headers).toEqual({ [ASK_PROPOSED_BY_HEADER]: ASK_AGENT_PROPOSER });
    expect(withProposalProvenance(headers, { fields: ['name'] })).toEqual({ fields: ['name'], proposedBy: 'ask-agent', proposalId: 'd-9' });
  });
});
