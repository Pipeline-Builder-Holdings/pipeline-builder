'use client';

import { Badge } from '@/components/ui/Badge';
import { useState, useRef } from 'react';
import { ShieldOff, Check, X, Plus, Clock, Trash2, Upload, CalendarClock } from 'lucide-react';
import api from '@/lib/api';
import { useMutation } from '@/hooks/useMutation';
import { Pagination } from '@/components/ui/Pagination';
import { useToast } from '@/components/ui/Toast';
import { TextEmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { IconButton } from '@/components/ui/IconButton';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { RetryError } from '@/components/ui/RetryError';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { useServerPagination } from '@/hooks/useServerPagination';
import { useDelete } from '@/hooks/useDelete';
import type { ComplianceExemption } from '@/types/compliance';
import { RULE_TARGET_IDS, RULE_TARGET_LABELS, EXEMPTION_STATUS_IDS, EXEMPTION_STATUS_META } from '@/lib/compliance-styles';
import { parseCsv } from '@/lib/csv';
import { formatDate } from '@/lib/format';
import { formatError } from '@/lib/constants';
import { localDay, localDayEndIso } from '@/lib/local-day';
import { LoadingSpinner } from '@/components/ui/Loading';

interface ExemptionManagerProps {
  /** No `compliance:write`: no approve / reject / extend / delete. Requesting
   *  and the CSV import stay — those routes need only `compliance:read`. */
  readOnly?: boolean;
  /** A read-only (impersonation) session, which refuses even the
   *  `compliance:read` POSTs: no request or import either. */
  sessionReadOnly?: boolean;
}

/**
 * A CSV `expiresAt` cell as the ISO instant the API takes: a bare `YYYY-MM-DD`
 * is the end of that day in the viewer's zone; any other parseable date is its
 * instant. Null when the cell is not a date.
 */
function toExpiryInstant(cell: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(cell)) {
    // A day off the calendar (`2027-02-30`) passes through unconverted.
    const iso = localDayEndIso(cell);
    return iso === cell ? null : iso;
  }
  const ms = Date.parse(cell);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

type ExemptionForm = { ruleId: string; entityType: 'plugin' | 'pipeline'; entityId: string; entityName: string; reason: string };
const EMPTY_FORM: ExemptionForm = { ruleId: '', entityType: 'plugin', entityId: '', entityName: '', reason: '' };

/** CSV import: the columns every row needs, and the server's per-file row cap. */
const REQUIRED_COLS = ['ruleId', 'entityType', 'entityId', 'reason'];
const IMPORT_ROW_LIMIT = 500;
/** How many offending rows an import refusal names before "and N more". */
const ROWS_NAMED = 10;

/** "row(s) 2, 5, 9 and 3 more" — the rows an import refusal points at. */
function rowList(rows: number[]): string {
  const more = rows.length - ROWS_NAMED;
  return `row(s) ${rows.slice(0, ROWS_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

export default function ExemptionManager({ readOnly = false, sessionReadOnly = false }: ExemptionManagerProps) {
  const canRequest = !sessionReadOnly;
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<ExemptionForm>(EMPTY_FORM);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  /** The exemption whose review (approve / reject) is in flight — a second
   *  click would send a second `PUT /:id/review`, which the server refuses. */
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  // Extend-expiry form: the exemption being extended, the chosen local day, and
  // the server's refusal (shown in place so the date can be corrected).
  const [extendingId, setExtendingId] = useState<string | null>(null);
  const [extendDay, setExtendDay] = useState('');
  const [extendError, setExtendError] = useState<string | null>(null);
  const [extending, setExtending] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ created: number; skipped: number; total: number } | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    items: exemptions,
    pagination,
    loading,
    error: fetchError,
    setOffset,
    setLimit,
    refetch: fetchExemptions,
  } = useServerPagination<ComplianceExemption, { status: string }>(
    async ({ offset, limit, filters, signal }) => {
      const params: Record<string, string | number> = { limit, offset };
      if (filters.status) params.status = filters.status;
      const res = await api.getExemptions(params, { signal });
      // A refused read is an error, not "no exemptions": an empty list here reads
      // as "nothing is exempted" while exemptions may well be in force.
      if (!res.success || !res.data) throw new Error(res.message || 'Failed to load exemptions');
      return {
        items: res.data.exemptions,
        pagination: res.data.pagination
          ? { offset: res.data.pagination.offset, limit: res.data.pagination.limit, total: res.data.pagination.total }
          : { offset, limit, total: res.data.exemptions.length },
      };
    },
    { status: statusFilter },
  );

  const create = useMutation({
    fn: async (data: ExemptionForm) => {
      // Trimmed: the API only requires a non-empty reason, so "   " would
      // otherwise be filed as the justification.
      const res = await api.createExemption({
        ruleId: data.ruleId.trim(),
        entityType: data.entityType,
        entityId: data.entityId.trim(),
        entityName: data.entityName.trim() || undefined,
        reason: data.reason.trim(),
      });
      if (!res.success) throw new Error(res.message || 'Failed to create exemption');
      return res;
    },
    errorFallback: 'Failed to create exemption',
    toast: { error: true },
    onSuccess: () => {
      setShowForm(false);
      setForm(EMPTY_FORM);
      toast.success('Exemption requested');
      fetchExemptions();
    },
  });
  const submitting = create.pending;

  const formComplete = !!(form.ruleId.trim() && form.entityId.trim() && form.reason.trim());
  const handleCreate = async () => {
    if (!formComplete) return;
    await create.run(form);
  };

  const handleApprove = async (id: string) => {
    if (reviewingId) return;
    setReviewingId(id);
    try {
      await api.reviewExemption(id, 'approved');
      toast.success('Exemption approved');
      fetchExemptions();
    } catch (err) {
      toast.error(formatError(err, 'Failed to approve exemption'));
    } finally {
      setReviewingId(null);
    }
  };

  const handleReject = async (id: string) => {
    if (reviewingId) return;
    setReviewingId(id);
    try {
      await api.reviewExemption(id, 'rejected', rejectionReason.trim() || undefined);
      setRejectingId(null);
      setRejectionReason('');
      toast.success('Exemption rejected');
      fetchExemptions();
    } catch (err) {
      toast.error(formatError(err, 'Failed to reject exemption'));
    } finally {
      setReviewingId(null);
    }
  };

  // `useDelete` owns the step-up replay: a delete refused pending re-auth
  // completes and refreshes once the person confirms in the global dialog.
  const del = useDelete<{ id: string; label: string }>(
    (ex) => api.deleteExemption(ex.id),
    () => { toast.success('Exemption deleted'); fetchExemptions(); },
    (err) => toast.error(formatError(err, 'Failed to delete exemption')),
  );

  // Bulk-import exemptions from a user-uploaded CSV.
  // Required columns: ruleId, entityType, entityId, reason.
  // Optional: entityName, expiresAt (a YYYY-MM-DD day or an ISO date-time).
  // Caps at IMPORT_ROW_LIMIT rows server-side; entityType is validated here before send.
  const handleBulkImport = async (file: File) => {
    setBulkError(null);
    setBulkResult(null);
    try {
      const text = await file.text();
      const parsed = parseCsv(text);
      if (parsed.rowCount === 0) {
        setBulkError('CSV is empty.');
        return;
      }
      const missing = REQUIRED_COLS.filter((c) => !parsed.headers.includes(c));
      if (missing.length > 0) {
        setBulkError(`Missing required column(s): ${missing.join(', ')}. Required: ${REQUIRED_COLS.join(', ')}.`);
        return;
      }
      if (parsed.rowCount > IMPORT_ROW_LIMIT) {
        setBulkError(`Row count (${parsed.rowCount}) exceeds the ${IMPORT_ROW_LIMIT}-row import limit. Split the file and retry.`);
        return;
      }

      // entityType is VALIDATED, not coerced: coercing anything but the exact
      // string `pipeline` to `'plugin'` would turn a row saying `Pipeline` or
      // `pipeline ` (cells are not trimmed) into a PLUGIN exemption carrying the
      // pipeline's id — reported as created, and never exempting the pipeline.
      // Trim and case-fold, and refuse the file rather than guess.
      const badType: number[] = [];
      // expiresAt goes to `z.string().datetime()` (UTC `Z` only), so one bare
      // day or offset form failed the WHOLE file. A bare day means the END of
      // that local day (as the extend form does); any other parseable date is
      // normalised to its ISO instant; anything else refuses the file by row.
      const badExpiry: number[] = [];
      // A PARTLY filled row is refused by row, not dropped: dropping it left the
      // result reading "Imported N" with the missing row never mentioned. A
      // wholly blank row (a spreadsheet's trailing `,,,`) is no row at all.
      const incomplete: number[] = [];
      const parsedExemptions = parsed.rows
        .map((r, i) => ({ r, row: i + 2 })) // +2: 1-based, after the header
        .flatMap(({ r, row }) => {
          const ruleId = r.ruleId?.trim();
          const entityId = r.entityId?.trim();
          const reason = r.reason?.trim();
          if (!ruleId || !entityId || !reason) {
            if (Object.values(r).some((v) => v.trim() !== '')) incomplete.push(row);
            return [];
          }
          const entityType = (r.entityType ?? '').trim().toLowerCase();
          if (entityType !== 'plugin' && entityType !== 'pipeline') badType.push(row);
          const expiresRaw = r.expiresAt?.trim();
          const expiresAt = expiresRaw ? toExpiryInstant(expiresRaw) ?? undefined : undefined;
          if (expiresRaw && !expiresAt) badExpiry.push(row);
          return [{
            ruleId,
            entityType: entityType as 'plugin' | 'pipeline',
            entityId,
            entityName: r.entityName?.trim() || undefined,
            reason,
            expiresAt,
          }];
        });

      if (incomplete.length > 0) {
        setBulkError(`A row is missing ruleId, entityId or reason — check ${rowList(incomplete)}. Nothing was imported.`);
        return;
      }

      if (badType.length > 0) {
        setBulkError(`entityType must be "plugin" or "pipeline" — check ${rowList(badType)}. Nothing was imported.`);
        return;
      }

      if (badExpiry.length > 0) {
        setBulkError(`expiresAt must be a date (YYYY-MM-DD) or an ISO date-time — check ${rowList(badExpiry)}. Nothing was imported.`);
        return;
      }

      if (parsedExemptions.length === 0) {
        setBulkError('No rows had all required fields filled.');
        return;
      }

      const res = await api.bulkCreateExemptions(parsedExemptions);
      if (res.success && res.data) {
        setBulkResult({ created: res.data.created, skipped: res.data.skipped, total: parsed.rowCount });
        fetchExemptions();
      } else {
        setBulkError(res.message || 'The import was refused. Nothing was imported.');
      }
    } catch (err) {
      setBulkError(formatError(err, 'Failed to import CSV.'));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // One file at a time: a second one picked meanwhile would be imported twice over.
  const bulkImport = useMutation({ fn: handleBulkImport });

  const openExtend = (id: string) => {
    setExtendingId(id);
    setExtendDay('');
    setExtendError(null);
  };
  const closeExtend = () => {
    setExtendingId(null);
    setExtendDay('');
    setExtendError(null);
  };

  const handleExtend = async (id: string) => {
    if (!extendDay || extending) return;
    setExtending(true);
    setExtendError(null);
    try {
      // The END of the chosen day in the viewer's time zone: "valid until the
      // 30th" covers the 30th.
      await api.extendExemptionExpiry(id, localDayEndIso(extendDay));
      closeExtend();
      toast.success('Exemption expiry extended');
      fetchExemptions();
    } catch (err) {
      setExtendError(formatError(err, 'Failed to extend the exemption'));
    } finally {
      setExtending(false);
    }
  };

  const openReject = (id: string) => {
    setRejectingId(id);
    setRejectionReason('');
  };

  // Only the FIRST load blanks the panel: a re-read after approve / reject /
  // import keeps the list (and an open reject form) on screen.
  if (loading && exemptions.length === 0 && !fetchError) {
    return <div className="flex items-center justify-center py-12"><LoadingSpinner label="Loading exemptions" /></div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldOff className="h-5 w-5 text-warning" />
          <h2 className="text-lg font-semibold text-fg">Exemptions</h2>
        </div>
        <div className="flex gap-2">
          <FilterSelect
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter exemptions by status"
          >
            <option value="">All statuses</option>
            {EXEMPTION_STATUS_IDS.map((st) => <option key={st} value={st}>{EXEMPTION_STATUS_META[st].label}</option>)}
          </FilterSelect>
          {canRequest && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void bulkImport.run(f);
                }}
                className="hidden"
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                loading={bulkImport.pending}
                title="Import exemptions from a CSV (columns: ruleId, entityType, entityId, reason; optional: entityName, expiresAt)"
              >
                <Upload className="h-4 w-4" /> Import CSV
              </Button>
              <Button variant="primary" size="sm" onClick={() => setShowForm(!showForm)}>
                <Plus className="h-4 w-4" /> Request
              </Button>
            </>
          )}
        </div>
      </div>

      <ErrorAlert message={bulkError} />
      <SuccessAlert
        message={bulkResult && (
          <>
            Imported <strong>{bulkResult.created}</strong> exemption{bulkResult.created === 1 ? '' : 's'}
            {bulkResult.skipped > 0 && <> ({bulkResult.skipped} skipped of {bulkResult.total})</>}.
          </>
        )}
      />

      {canRequest && showForm && (
        <div className="p-4 rounded-lg border border-info-border bg-info-bg space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Input aria-label="Rule ID" placeholder="Rule ID" value={form.ruleId} onChange={e => setForm(f => ({ ...f, ruleId: e.target.value }))} />
            <Select aria-label="Entity type" value={form.entityType} onChange={e => setForm(f => ({ ...f, entityType: e.target.value as 'plugin' | 'pipeline' }))}>
              {RULE_TARGET_IDS.map((t) => <option key={t} value={t}>{RULE_TARGET_LABELS[t]}</option>)}
            </Select>
            <Input aria-label="Entity ID" placeholder="Entity ID" value={form.entityId} onChange={e => setForm(f => ({ ...f, entityId: e.target.value }))} />
            <Input aria-label="Entity name (optional)" placeholder="Entity name (optional)" value={form.entityName} onChange={e => setForm(f => ({ ...f, entityName: e.target.value }))} />
          </div>
          <Textarea aria-label="Reason for exemption" placeholder="Reason for exemption..." value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))} rows={2} />
          <div className="flex gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={handleCreate}
              loading={submitting}
              disabled={!formComplete}
            >
              Submit Request
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setShowForm(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {fetchError ? (
        <RetryError message={formatError(fetchError, 'Failed to load exemptions')} onRetry={fetchExemptions} />
      ) : exemptions.length === 0 ? (
        <TextEmptyState>No exemptions found.</TextEmptyState>
      ) : (
        <>
        <div className="space-y-2">
          {exemptions.map((ex: ComplianceExemption) => {
            const statusMeta = EXEMPTION_STATUS_META[ex.status];
            // Only an approved exemption that has an expiry and has not lapsed
            // can be extended; anything else is a new request.
            const extendable = ex.status === 'approved' && !!ex.expiresAt && new Date(ex.expiresAt).getTime() > Date.now();
            return (
              <div key={ex.id} className="p-3 rounded-lg border border-default bg-surface">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Badge color={statusMeta.color}>{statusMeta.label}</Badge>
                    <div>
                      <div className="text-sm text-fg">{ex.entityName || ex.entityId}</div>
                      <div className="text-xs text-fg-muted">{ex.entityType} — {ex.reason.slice(0, 80)}{ex.reason.length > 80 ? '...' : ''}</div>
                    </div>
                    {ex.expiresAt && (
                      <div className="flex items-center gap-1 text-xs text-fg-subtle">
                        <Clock className="h-3 w-3" />
                        {formatDate(ex.expiresAt)}
                      </div>
                    )}
                  </div>
                  {!readOnly && (
                    <div className="flex items-center gap-1">
                      {ex.status === 'pending' && (
                        <>
                          <IconButton restTone="success" onClick={() => handleApprove(ex.id)} disabled={reviewingId !== null} title="Approve" aria-label="Approve">
                            <Check className="h-4 w-4" />
                          </IconButton>
                          <IconButton restTone="danger" onClick={() => openReject(ex.id)} disabled={reviewingId !== null} title="Reject" aria-label="Reject">
                            <X className="h-4 w-4" />
                          </IconButton>
                        </>
                      )}
                      {extendable && (
                        <IconButton onClick={() => openExtend(ex.id)} disabled={extending} title="Extend expiry" aria-label="Extend expiry">
                          <CalendarClock className="h-4 w-4" />
                        </IconButton>
                      )}
                      <IconButton tone="danger" onClick={() => del.open({ id: ex.id, label: ex.entityName || ex.entityId })} title="Delete" aria-label="Delete">
                        <Trash2 className="h-4 w-4" />
                      </IconButton>
                    </div>
                  )}
                </div>
                {ex.status === 'rejected' && ex.rejectionReason && (
                  <div className="mt-2 text-xs text-danger bg-danger-bg rounded px-2 py-1">
                    Rejection reason: {ex.rejectionReason}
                  </div>
                )}
                {!readOnly && extendable && extendingId === ex.id && (
                  <div className="mt-2 space-y-2">
                    <div className="flex gap-2 items-center">
                      <Input
                        type="date"
                        aria-label="New expiry date"
                        value={extendDay}
                        min={localDay(new Date(ex.expiresAt!))}
                        onChange={e => setExtendDay(e.target.value)}
                        disabled={extending}
                        className="flex-1"
                      />
                      <Button variant="primary" size="xs" onClick={() => void handleExtend(ex.id)} loading={extending} disabled={!extendDay}>
                        Save expiry
                      </Button>
                      <Button variant="secondary" size="xs" onClick={closeExtend} disabled={extending}>
                        Cancel
                      </Button>
                    </div>
                    <ErrorAlert message={extendError} />
                  </div>
                )}
                {rejectingId === ex.id && (
                  <div className="mt-2 flex gap-2">
                    <Input
                      value={rejectionReason}
                      onChange={e => setRejectionReason(e.target.value)}
                      placeholder="Reason for rejection (optional)"
                      aria-label="Reason for rejection (optional)"
                      disabled={reviewingId === ex.id}
                      className="flex-1"
                    />
                    <Button variant="danger" size="xs" onClick={() => handleReject(ex.id)} loading={reviewingId === ex.id}>
                      Confirm Reject
                    </Button>
                    <Button variant="secondary" size="xs" onClick={() => { setRejectingId(null); setRejectionReason(''); }} disabled={reviewingId === ex.id}>
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {pagination.total > pagination.limit && (
          <Pagination
            pagination={pagination}
            onPageChange={setOffset}
            onPageSizeChange={setLimit}
          />
        )}
        </>
      )}

      {del.target && (
        <DeleteConfirmModal
          title="Delete exemption"
          itemName={del.target.label}
          loading={del.loading}
          onCancel={del.close}
          onConfirm={() => void del.confirm()}
        />
      )}
    </div>
  );
}
