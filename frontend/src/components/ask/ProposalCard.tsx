// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import Link from 'next/link';
import { AlertTriangle, Check, Loader2 } from 'lucide-react';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import type { ProposalEntry } from './ask-chat';
import type { Proposal } from './proposal';
import { isDiffProposal, proposalMeta, proposalReady, requiredPermissions } from './proposal';
import { ProposalDetails } from './ProposalDetails';
import { ProposalNotes } from './ProposalNotes';
import { RepositoryReadNote } from './RepositoryReadNote';

interface ProposalCardProps {
  /** The draft the agent proposed on this message. */
  proposal: Proposal;
  /** Its commit state and error. */
  status: ProposalEntry['status'];
  error: ProposalEntry['error'];
  /** Whether this viewer may commit a proposal (every permission its route needs, and not read-only). */
  commitAllowed: (p: Proposal) => boolean;
  isReadOnly: boolean;
  onCommit: () => void;
  onDismiss: () => void;
  /** Close the drawer (following the created entity's link navigates away). */
  onClose: () => void;
  /** After a create: the new entity's own page (a report's deep link), in place of the kind's page. */
  createdHref?: string;
}

/** The keys left out for want of a readable current value, each with why when the tool said (`key (needs compliance:read)`). */
function unreadableList(p: Proposal): string {
  return (p.unreadableFields ?? []).map((key) => {
    const reason = p.unreadableReasons && Object.hasOwn(p.unreadableReasons, key) ? p.unreadableReasons[key] : undefined;
    return reason ? `${key} (${reason})` : key;
  }).join(', ');
}

/**
 * A proposal the Ask agent drafted, as a reviewable card: what it is, the
 * org's policy notes, what the tool left out, the diff or spec, and the
 * Apply / Dismiss actions with the commit state.
 */
export function ProposalCard({ proposal, status, error, commitAllowed, isReadOnly, onCommit, onDismiss, onClose, createdHref }: ProposalCardProps) {
  const meta = proposalMeta(proposal);
  if (!meta) return null; // ignore an unrecognized proposal kind rather than crash
  const Icon = meta.icon;
  const ready = proposalReady(proposal);
  const diffKind = isDiffProposal(proposal);
  const report = proposal.kind === 'report';
  // A report draft is short and every line of it is a decision (who receives it,
  // what never turns on), so it is open like a diff rather than folded away. A
  // declined one has no draft to review, only its reason.
  const openReview = diffKind || report;
  const showReview = !(report && proposal.error);
  const notices = (proposal.notices ?? []).filter((n): n is string => typeof n === 'string' && n.trim().length > 0).slice(0, 5);
  // The write route's own permission — without it the action stays
  // visible (the draft is still worth reading) but inert, saying why.
  const allowed = commitAllowed(proposal);
  const needed = requiredPermissions(proposal).join(' + ');
  // WHY it is inert, not just that it is. In a read-only session
  // the operator may well hold the permission — naming it would
  // send them to look for a grant they already have.
  const blockedReason = isReadOnly ? READ_ONLY_REASON : `Requires the ${needed} permission`;
  // The server refused the draft's provenance: no click of Apply can fix that.
  const refused = status === 'expired' || status === 'unverified';
  return (
    <div className="mt-2 rounded-xl border border-default p-3 bg-surface" data-testid="ask-proposal-card" data-kind={proposal.kind}>
      <div className="flex items-center gap-2 text-sm font-medium text-fg">
        <Icon className="w-4 h-4" style={{ color: 'var(--pb-brand)' }} /> {meta.label}
        {proposal.target && <span className="font-normal text-fg-muted">{proposal.target}</span>}
      </div>
      {/* A report's review prints what it never turns on; its description says the same for the model. */}
      {proposal.description && !report && (
        <p className="mt-1 text-xs text-fg-muted">{proposal.description}</p>
      )}
      {proposal.error && (
        <p className="mt-1 text-xs text-warning-strong">{proposal.error}</p>
      )}
      <RepositoryReadNote p={proposal} />
      {/* The tool's own notes on the draft (what it could not check), as plain text. */}
      {notices.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-2xs text-warning-strong" data-testid="ask-notices">
          {notices.map((n, i) => <li key={`${i}:${n}`}>{n}</li>)}
        </ul>
      )}
      {/* The org's own policy verdict, and whether the create route
          would refuse the draft — above the fold, not behind a summary. */}
      <ProposalNotes p={proposal} />
      {/* Fields the TOOL refused before drafting (outside its allowlist).
          Surfaced rather than swallowed: a draft that asked for something
          it may not touch is the signal worth seeing. */}
      {proposal.refusedFields && proposal.refusedFields.length > 0 && (
        <p className="mt-1 text-2xs text-warning-strong" data-testid="ask-tool-refused">
          Not proposable, and left out of this draft: {proposal.refusedFields.join(', ')}.
        </p>
      )}
      {/* A redacted secret's placeholder restored at a DIFFERENT path: applying
          copies the stored secret to that field. Not refused (moving a secret
          can be the point), but never something to apply without noticing. */}
      {proposal.relocatedSecrets && proposal.relocatedSecrets.length > 0 && (
        <p className="mt-1 flex items-start gap-1 text-2xs text-warning-strong" data-testid="ask-relocated-secrets">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            A stored secret would be copied to a new place: {proposal.relocatedSecrets.join(', ')}.
            Apply only if you meant to move it there.
          </span>
        </p>
      )}
      {/* Drafted but not appliable: a value outside the setting's
          declared domain, or one whose current value could not be
          read — so there is no baseline to re-read against. */}
      {((proposal.invalidFields?.length ?? 0) + (proposal.unreadableFields?.length ?? 0)) > 0 && (
        <p className="mt-1 text-2xs text-warning-strong" data-testid="ask-tool-dropped">
          {proposal.invalidFields?.length ? `Out-of-range values, left out: ${proposal.invalidFields.join(', ')}. ` : ''}
          {proposal.unreadableFields?.length ? `Current value could not be read, so not proposed: ${unreadableList(proposal)}.` : ''}
        </p>
      )}
      {meta.filesRequest && (
        <p className="mt-1 text-2xs text-fg-muted" data-testid="ask-files-request">
          This files a request in the organization&apos;s approval queue. An approver decides — nothing changes when you submit it.
        </p>
      )}
      {/* The diff / drafted spec — review before committing (nothing
          is committed sight-unseen), and for an edit the reviewed
          diff is exactly what gets sent. */}
      {showReview && (
        <details className="mt-2 text-xs" open={openReview}>
          <summary className="cursor-pointer select-none text-fg-muted hover:text-brand">
            {diffKind ? 'Review the change' : report ? 'Review the report' : 'Review full spec'}
          </summary>
          <div className="mt-2">
            <ProposalDetails p={proposal} />
          </div>
        </details>
      )}
      {status === 'created' ? (
        <div className="mt-2 inline-flex items-center gap-1 text-xs text-success">
          <Check className="w-3.5 h-3.5" />{' '}
          <Link href={createdHref ?? meta.href} onClick={onClose} className="underline hover:text-brand">{meta.createdText}</Link>
        </div>
      ) : (
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onCommit()}
            disabled={status === 'creating' || refused || !ready || !allowed}
            title={allowed ? undefined : blockedReason}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-white text-xs disabled:opacity-50"
            style={{ background: 'var(--pb-brand-solid)' }}
          >
            {status === 'creating'
              ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> {meta.busyLabel}</>
              : meta.createLabel}
          </button>
          <button
            type="button"
            onClick={() => onDismiss()}
            disabled={status === 'creating'}
            className="px-3 py-1.5 rounded-lg text-xs text-fg-muted border border-default hover:text-fg disabled:opacity-50"
          >
            Dismiss
          </button>
          <span className="text-2xs text-fg-muted">
            {refused ? null
              : !allowed ? blockedReason
                : ready ? meta.reviewHint
                  : proposal.validation?.valid === false ? 'Creating it as drafted would be refused (see above).'
                    : 'Draft incomplete'}
          </span>
        </div>
      )}
      {(status === 'error' || status === 'unverified') && (
        <p role="alert" className="mt-1 text-xs text-danger" {...(status === 'unverified' ? { 'data-testid': 'ask-unverified' } : {})}>{error}</p>
      )}
      {/* The draft outlived its signed lifetime: nothing was written, and the
          fix is a fresh draft, so Apply is off and the card says so. */}
      {status === 'expired' && (
        <p role="status" className="mt-1 flex items-start gap-1 text-xs text-warning-strong" data-testid="ask-expired">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {/* Refused, not failed: the live state moved after the draft was
          reviewed, so the approved diff is no longer the diff that
          would be applied — and nothing was written. */}
      {status === 'stale' && (
        <p role="status" className="mt-1 flex items-start gap-1 text-xs text-warning-strong" data-testid="ask-stale">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
