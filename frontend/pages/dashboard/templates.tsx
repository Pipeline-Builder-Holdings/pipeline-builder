// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Badge } from '@/components/ui/Badge';
import { visibilityColor, visibilityRung } from '@/components/ui/visibility-rungs';
import { useState, useEffect, useCallback, useId, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';
import Link from 'next/link';
import { LayoutTemplate, RefreshCw, Sparkles, Upload, Trash2, Pencil, Copy, X } from 'lucide-react';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useFetch } from '@/hooks/useFetch';
import { useUrlTab } from '@/hooks/useUrlTab';
import { AccessDenied } from '@/components/ui/AccessDenied';
import { useToast } from '@/components/ui/Toast';
import { formatError, SYSTEM_ORG_ID } from '@/lib/constants';
import { isSystemOrgActive } from '@/lib/ecosystem-access';
import { useDebounce } from '@/hooks/useDebounce';
import { SearchInput } from '@/components/ui/SearchInput';
import { FilterSelect } from '@/components/ui/FilterSelect';
import { LoadingPage } from '@/components/ui/Loading';
import { DashboardLayout } from '@/components/ui/DashboardLayout';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { Modal } from '@/components/ui/Modal';
import { DeleteConfirmModal } from '@/components/ui/DeleteConfirmModal';
import { useDelete } from '@/hooks/useDelete';
import { ResourceList } from '@/components/ui/ResourceList';
import { TabBar } from '@/components/ui/TabBar';
import api from '@/lib/api';
import type { PipelineTemplate, TemplateInput, Visibility } from '@/types';
import { pipelineSaveToasts } from '@/lib/pipeline-security';
import { useMutation } from '@/hooks/useMutation';
import { FormField } from '@/components/ui/FormField';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { derivedPipelineNamePreview, pipelineNameFieldError, projectFieldError } from '@/lib/pipeline-naming';
import { canModify } from '@/lib/resource-helpers';

// Authoring modals and the recently-deleted panel load on first use.
const RecentlyDeletedPanel = dynamic(() => import('@/components/RecentlyDeletedPanel').then((m) => m.RecentlyDeletedPanel), { ssr: false });
const CreateTemplateModal = dynamic(() => import('@/components/pipeline/CreateTemplateModal').then((m) => m.CreateTemplateModal), { ssr: false });
const EditTemplateModal = dynamic(() => import('@/components/pipeline/EditTemplateModal'), { ssr: false });
const ImportTemplateModal = dynamic(() => import('@/components/pipeline/ImportTemplateModal').then((m) => m.ImportTemplateModal), { ssr: false });

/** Gallery page size (the server pages the catalog; this is the first page's size). */
const TEMPLATE_PAGE_SIZE = 24;

/** Coerce a form value (always a string from inputs) to its declared type.
 *  Empty values are filtered out by the caller before this runs. */
function coerceValue(type: TemplateInput['type'], raw: string | boolean): string | number | boolean {
  if (type === 'boolean') return typeof raw === 'boolean' ? raw : raw === 'true';
  if (type === 'number') return Number(raw);
  return String(raw);
}

/** A boolean input's stored default as the checkbox's state. The schema lets a default be a
 *  string (an imported or API-written template), and instantiate reads "false" / "0" as false —
 *  `Boolean("false")` would seed the box checked and send true. */
function booleanDefault(value: string | number | boolean): boolean {
  if (typeof value === 'boolean') return value;
  const v = String(value).trim().toLowerCase();
  return v === 'true' || v === '1';
}

/** The two states of the list, as the query string spells them. */
const DELETED_VIEWS = ['active', 'deleted'] as const;

/**
 * The page's two tabs (`?tab=`): your org's templates, and the catalog other
 * orgs share with you (the system org's public starters, a parent org's).
 * Each maps to the list's server-side `scope`, so paging and totals are per tab.
 */
const SCOPE_TABS = ['mine', 'catalog'] as const;
type ScopeTab = (typeof SCOPE_TABS)[number];
/** A caller in the system org OWNS the system catalog: it is their "mine". */
const MINE_ONLY = ['mine'] as const;
const SCOPE_OF: Record<ScopeTab, 'own' | 'catalog'> = { mine: 'own', catalog: 'catalog' };

/** Who shares a catalog template: the platform's own starters, or the parent org. */
function catalogSource(t: PipelineTemplate): string {
  return (t.orgId ?? '').toLowerCase() === SYSTEM_ORG_ID ? 'System' : 'Parent org';
}

/**
 * Golden-path templates gallery. Browse the shared catalog, fill a template's
 * declared inputs, and instantiate it into a real pipeline (the instantiate
 * endpoint renders the props; creation goes through the normal pipeline-create
 * path, so compliance + quota still apply).
 */
export default function TemplatesPage() {
  const uid = useId();
  const { accessDenied, user, isReady, isSuperAdmin, can } = useAuthGuard();
  const toast = useToast();
  const router = useRouter();
  // Authoring a template is `templates:*`; INSTANTIATING one creates a pipeline,
  // which is still gated by `pipelines:write` on the create endpoint — the two
  // are deliberately separate so a curator can author starters without pipeline
  // write access, and a developer can use them without authoring any.
  const canWrite = can('templates:write');
  const canPublish = can('templates:publish');
  const canCreatePipeline = can('pipelines:write');
  const canPublishPipeline = can('pipelines:publish');
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  // In the URL: the deleted view is where someone goes to RESTORE something, so
  // "here is the one that got deleted" needs to be a link, and a refresh after a
  // restore should not bounce back to the active list.
  const [deletedView, setDeletedView] = useUrlTab<'active' | 'deleted'>('view', DELETED_VIEWS, 'active');

  const [editTarget, setEditTarget] = useState<PipelineTemplate | null>(null);

  // My templates / Catalog. The system org owns the catalog, so it has no
  // Catalog tab. Leaving a tab drops the Recently-deleted view (a My-templates view).
  const ownsCatalog = isSystemOrgActive(user);
  // Start on the tab a deep link names, so its first fetch is the right scope.
  const linkedCatalog = !ownsCatalog && router.query.tab === 'catalog';
  const [scopeTab, setScopeTab] = useUrlTab<ScopeTab>('tab', ownsCatalog ? MINE_ONLY : SCOPE_TABS, linkedCatalog ? 'catalog' : 'mine', { clearOnSelect: ['view'] });
  const onCatalog = scopeTab === 'catalog';

  // Search (debounced, server-side `name`) and category, within the active tab.
  // `?name=` (a pipeline's "made from template" link) starts the search on it.
  const [search, setSearch] = useState(() => (typeof router.query.name === 'string' ? router.query.name : ''));
  const debouncedSearch = useDebounce(search.trim(), 300);
  const [category, setCategory] = useState('');
  // Categories offered: every one seen in this tab so far (the server has no
  // category list), so filtering never removes the option in use.
  const seenCategories = useRef<Record<ScopeTab, Set<string>>>({ mine: new Set(), catalog: new Set() });
  // From a plugin's "In N templates" link: only templates that reference it.
  // In the URL (that link is the way in), kept across both tabs, cleared by its chip.
  const pluginFilter = typeof router.query.plugin === 'string' && router.query.plugin ? router.query.plugin : '';
  const clearPluginFilter = () => {
    const { plugin: _plugin, ...query } = router.query;
    void router.replace({ pathname: router.pathname, query }, undefined, { shallow: true });
  };

  // Mirrors the backend gate on PUT/DELETE /pipeline-templates/:id: both routes
  // need templates:write and scope to the caller's org (another org's template —
  // the system catalog, a parent org's — is read-only here); then the ladder: a
  // PUBLIC (shared) template also needs templates:publish, and a PRIVATE one
  // belongs to its author alone (`createdBy` is the author's user id).
  const canManage = useCallback(
    (t: PipelineTemplate) => isSuperAdmin
      || (canWrite && canModify(t, { isSuperAdmin, canPublish, userId: user?.id, orgId: user?.organizationId })),
    [canPublish, canWrite, isSuperAdmin, user?.id, user?.organizationId],
  );

  // Server-paged gallery: one limit/offset window at a time, with the server's
  // total — no silent cap on how much of the catalog is reachable.
  const [page, setPage] = useState({ offset: 0, limit: TEMPLATE_PAGE_SIZE });
  const { data, loading, error: fetchError, refetch: fetchAll } = useFetch(async () => {
    if (!isReady) return null;
    const res = await api.listPipelineTemplates({
      limit: String(page.limit),
      offset: String(page.offset),
      includeTotal: 'true',
      scope: SCOPE_OF[scopeTab],
      ...(debouncedSearch ? { name: debouncedSearch } : {}),
      ...(category ? { category } : {}),
      ...(pluginFilter ? { plugin: pluginFilter } : {}),
    });
    if (!res.success || !res.data) throw new Error('Failed to load templates');
    // `filtered` is the search box and category; the plugin filter came with
    // the link, so an org with none of its own that use it lands on the Catalog.
    return { ...res.data, tab: scopeTab, filtered: !!debouncedSearch || !!category, byPlugin: !!pluginFilter };
  }, [isReady, page.offset, page.limit, scopeTab, debouncedSearch, category, pluginFilter], { keepPreviousData: true });
  const templates: PipelineTemplate[] = data?.templates ?? [];
  const total = data?.pagination?.total ?? templates.length;
  if (data) for (const t of data.templates) if (t.category) seenCategories.current[data.tab].add(t.category);
  const categoryOptions = [...new Set([...seenCategories.current[scopeTab], ...(category ? [category] : [])])].sort();

  // A new tab or filter starts on page 1.
  useEffect(() => { setPage((p) => (p.offset === 0 ? p : { ...p, offset: 0 })); }, [scopeTab, debouncedSearch, category, pluginFilter]);
  // The category filter belongs to one tab.
  useEffect(() => { setCategory(''); }, [scopeTab]);

  // First visit with no tab in the URL: an org with no templates of its own
  // opens on the Catalog instead of an empty page. Decided once, on the first
  // unfiltered My-templates answer.
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || !router.isReady || !data || data.tab !== 'mine' || data.filtered) return;
    landed.current = true;
    if (!router.query.tab && !ownsCatalog && data.pagination?.total === 0 && deletedView === 'active') setScopeTab('catalog');
  }, [data, router.isReady, router.query.tab, ownsCatalog, deletedView, setScopeTab]);
  const error = fetchError ? formatError(fetchError, 'Failed to load templates') : null;

  // Catalog cards: the plugins each template needs that this org can't resolve
  // yet, checked once per page. Best-effort: on failure the cards say nothing
  // (Use template still warns before anything is created).
  const catalogIds = onCatalog ? templates.map((t) => t.id).join(',') : '';
  const { data: pluginChecks } = useFetch(async () => {
    if (!catalogIds) return {};
    try {
      return (await api.checkPipelineTemplatePlugins(catalogIds.split(','))).data?.checks ?? {};
    } catch {
      return {};
    }
  }, [catalogIds]);
  // A delete that emptied the last page steps back one page instead of
  // stranding the viewer on an empty one.
  useEffect(() => {
    if (data && data.templates.length === 0 && page.offset > 0) {
      setPage((p) => ({ ...p, offset: Math.max(0, p.offset - p.limit) }));
    }
  }, [data, page.offset]);

  // Instantiate modal state
  const [selected, setSelected] = useState<PipelineTemplate | null>(null);
  const [project, setProject] = useState('');
  const [pipelineName, setPipelineName] = useState('');
  // Visibility of the PIPELINE this creates — `org` is the pipeline create default.
  const [pipelineVisibility, setPipelineVisibility] = useState<Visibility>('org');
  const [inputValues, setInputValues] = useState<Record<string, string | boolean>>({});

  const openInstantiate = (t: PipelineTemplate) => {
    setSelected(t);
    setProject('');
    setPipelineName('');
    setPipelineVisibility('org');
    // Seed input values from declared defaults.
    const seed: Record<string, string | boolean> = {};
    for (const inp of t.inputs || []) {
      if (inp.default !== undefined) seed[inp.name] = inp.type === 'boolean' ? booleanDefault(inp.default) : String(inp.default);
      else if (inp.type === 'boolean') seed[inp.name] = false;
      else seed[inp.name] = '';
    }
    setInputValues(seed);
  };

  // The org's pipeline identity: shown read-only and never sent — the
  // instantiate route sets it on the rendered props, as a create would.
  const { organization } = usePipelineIdentity();
  const trimmedProject = project.trim();
  const projectError = trimmedProject ? projectFieldError(trimmedProject, organization) : null;
  const nameError = pipelineNameFieldError(pipelineName);

  const instantiate = useMutation({
    fn: async (template: PipelineTemplate) => {
      const inputs: Record<string, string | number | boolean> = {};
      for (const inp of template.inputs || []) {
        const raw = inputValues[inp.name];
        if (raw === undefined || raw === '') continue;
        inputs[inp.name] = coerceValue(inp.type, raw);
      }
      const inst = await api.instantiatePipelineTemplate(template.id, {
        project: project.trim(),
        pipelineName: pipelineName.trim() || undefined,
        inputs,
      });
      if (!inst.success || !inst.data) {
        throw new Error((inst as { message?: string }).message || 'Failed to render template');
      }

      const created = await api.createPipeline({
        project: project.trim(),
        pipelineName: pipelineName.trim() || undefined,
        description: inst.data.description,
        keywords: inst.data.keywords,
        visibility: pipelineVisibility,
        props: inst.data.props,
        // Recorded on the pipeline, so it can say when this template changes.
        templateId: template.id,
      });
      if (!created.success || !created.data) {
        // Surface the real reason (compliance / quota / validation), not a generic message.
        throw new Error((created as { message?: string }).message || 'Template rendered, but pipeline creation failed');
      }
      return created.data;
    },
    // The new pipeline must show up in every cached pipeline list.
    invalidates: ['pipelines'],
    errorFallback: 'Failed to create pipeline from template',
    toast: { error: true },
    onSuccess: (created) => {
      toast.success('Pipeline created from template');
      for (const t of pipelineSaveToasts(created)) toast[t.type](t.message, 12000);
      setSelected(null);
      void router.push(`/dashboard/pipelines/${created.pipeline.id}`);
    },
  });
  const submitting = instantiate.pending;

  const handleCreate = async () => {
    if (!selected) return;
    if (!project.trim()) { toast.error('Project is required'); return; }
    if (projectError) { toast.error(projectError); return; }
    if (nameError) { toast.error(nameError); return; }
    // Client-side input validation (server re-validates).
    for (const inp of selected.inputs || []) {
      const v = inputValues[inp.name];
      if (inp.required && inp.default === undefined && (v === undefined || v === '')) {
        toast.error(`Input "${inp.label || inp.name}" is required`); return;
      }
      if (inp.type === 'number' && v !== undefined && v !== '' && !Number.isFinite(Number(v))) {
        toast.error(`Input "${inp.label || inp.name}" must be a number`); return;
      }
    }
    await instantiate.run(selected);
  };

  // Duplicate a catalog template into this org as a private draft, so it can be
  // changed (catalog cards are read-only). The full record is read first: the
  // list may project fields away.
  const duplicate = useMutation({
    fn: async (t: PipelineTemplate) => {
      const full = await api.getPipelineTemplate(t.id);
      const src = full.success && full.data ? full.data.template : t;
      const res = await api.createPipelineTemplate({
        name: src.name,
        ...(src.description ? { description: src.description } : {}),
        keywords: src.keywords ?? [],
        category: src.category,
        visibility: 'private',
        props: src.props,
        inputs: src.inputs ?? [],
      });
      if (!res.success || !res.data) throw new Error((res as { message?: string }).message || 'Failed to duplicate template');
      return res.data.template;
    },
    errorFallback: 'Failed to duplicate template',
    toast: { error: true },
    onSuccess: (created) => {
      toast.success(`Copied “${created.name}” to My templates as a private draft`);
      setScopeTab('mine');
      void fetchAll();
    },
  });

  // `useDelete` also owns the step-up replay: a delete refused pending re-auth
  // refreshes the list once the person confirms, instead of toasting an error.
  const del = useDelete<PipelineTemplate>(
    async (t) => {
      const res = await api.deletePipelineTemplate(t.id);
      // Surface the real reason (permission / not found), not a generic message.
      if (!res.success) throw new Error(res.message || 'Failed to delete template');
    },
    () => { toast.success('Template deleted'); void fetchAll(); },
    (err) => toast.error(formatError(err, 'Failed to delete template')),
  );

  const modalFooter = (
    <div className="flex items-center justify-end gap-3">
      <Button variant="secondary" onClick={() => setSelected(null)} disabled={submitting}>Cancel</Button>
      <Button onClick={handleCreate} loading={submitting} disabledReason={canCreatePipeline ? undefined : 'Requires pipelines:write'}>Create pipeline</Button>
    </div>
  );

  if (accessDenied) return <AccessDenied denial={accessDenied} />;
  if (!isReady || !user) return <LoadingPage />;

  return (
    <DashboardLayout
      title="Templates"
      subtitle="Golden-path starters — instantiate a governed pipeline in a few fields"
      actions={
        <div className="flex items-center gap-2">
          {canWrite && (
            <Button variant="secondary" onClick={() => setShowImport(true)}>
              <Upload className="w-4 h-4 mr-1.5" /> Import
            </Button>
          )}
          {canWrite && (
            <Button onClick={() => setShowCreate(true)}>
              <LayoutTemplate className="w-4 h-4 mr-1.5" /> New template
            </Button>
          )}
          <IconButton onClick={fetchAll} title="Refresh" aria-label="Refresh" disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </IconButton>
        </div>
      }
    >
      <div className="page-section">
        {/* My templates / Catalog (the system org owns the catalog: no second tab). */}
        {!ownsCatalog && (
          <TabBar ariaLabel="Template sources"
            className="mb-4"
            items={[{ id: 'mine', label: 'My templates' }, { id: 'catalog', label: 'Catalog' }]}
            activeId={scopeTab}
            onSelect={(id) => setScopeTab(id as ScopeTab)}
          />
        )}

        {/* Active / Recently-deleted tabs (restore is write-gated; deletes are your own templates only). */}
        {canWrite && !onCatalog && (
          <TabBar ariaLabel="Template lists"
            className="mb-4"
            items={[{ id: 'active', label: 'Active' }, { id: 'deleted', label: 'Recently deleted' }]}
            activeId={deletedView}
            onSelect={(id) => setDeletedView(id as 'active' | 'deleted')}
          />
        )}

        {canWrite && !onCatalog && deletedView === 'deleted' ? (
          <RecentlyDeletedPanel
            resource="template"
            onRestored={fetchAll}
            // The tombstone list carries only the display `access` value, so the
            // private rung is gated by the backend's authorship check on restore.
            canRestoreRow={(r) => (r.visibility === 'public' ? canPublish : canWrite)}
          />
        ) : (
        <>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <SearchInput
            value={search}
            onChange={setSearch}
            onClear={() => setSearch('')}
            placeholder={onCatalog ? 'Search the catalog…' : 'Search your templates…'}
            aria-label="Search templates"
            containerClassName="flex-1 min-w-[12rem]"
          />
          {categoryOptions.length > 0 && (
            <FilterSelect aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {categoryOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </FilterSelect>
          )}
          {pluginFilter && (
            <span className="inline-flex items-center gap-1 rounded-full border border-default bg-surface-muted/50 px-2.5 py-1 text-xs text-fg" data-testid="plugin-filter">
              Uses plugin <code className="font-mono">{pluginFilter}</code>
              <button type="button" onClick={clearPluginFilter} aria-label={`Stop filtering by plugin ${pluginFilter}`} className="ml-0.5 text-fg-muted hover:text-fg">
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          )}
        </div>
        <ResourceList<PipelineTemplate>
          loading={loading}
          error={error}
          onRefresh={fetchAll}
          isEmpty={templates.length === 0}
          pagination={{ ...page, total }}
          onPageChange={(offset) => setPage((p) => ({ ...p, offset }))}
          onPageSizeChange={(limit) => setPage({ offset: 0, limit })}
          errorTitle="Failed to load templates"
          emptyState={data?.filtered || data?.byPlugin ? {
            icon: LayoutTemplate,
            title: 'No matching templates',
            description: data?.byPlugin && !data.filtered
              ? `No template in this tab uses ${pluginFilter}.`
              : 'No template in this tab matches your filters.',
            action: <Button variant="secondary" onClick={() => { setSearch(''); setCategory(''); if (pluginFilter) clearPluginFilter(); }}>Clear filters</Button>,
          } : onCatalog ? {
            icon: LayoutTemplate,
            title: 'No shared templates yet',
            description: isSuperAdmin
              ? 'The catalog shows the system org\'s public templates. Load the samples with deploy/bin/load-templates.sh (it skips any template whose plugins are not in the plugin catalog).'
              : 'Templates the platform or your parent organization share with you appear here.',
            action: canWrite ? (
              <Button variant="secondary" onClick={() => setScopeTab('mine')}>Go to My templates</Button>
            ) : undefined,
          } : {
            icon: LayoutTemplate,
            title: 'No templates yet',
            // Actionable empty state: explain the value, then offer the two ways
            // in. Read-only users can't publish, so they get context instead of
            // dead buttons.
            description: canWrite
              ? 'Golden-path templates let anyone spin up a governed pipeline by filling a few fields. Create one from an existing pipeline, import a template file, or copy one from the catalog — new templates start private, so you can iterate before sharing them with your org.'
              : 'Your own private drafts and templates shared with your org appear here. Ask an org admin to share one, or use one from the catalog.',
            action: (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {canWrite && (
                  <Button onClick={() => setShowCreate(true)}>
                    <LayoutTemplate className="w-4 h-4 mr-1.5" /> Create your first template
                  </Button>
                )}
                {canWrite && (
                  <Button variant="secondary" onClick={() => setShowImport(true)}>
                    <Upload className="w-4 h-4 mr-1.5" /> Import
                  </Button>
                )}
                {!ownsCatalog && (
                  <Button variant="secondary" onClick={() => setScopeTab('catalog')}>Browse the catalog</Button>
                )}
              </div>
            ),
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {templates.map((t) => (
              <Card key={t.id} className="flex flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold text-fg min-w-0 break-words">{t.name}</h3>
                  <div className="flex items-center gap-1 shrink-0">
                    {onCatalog && canWrite && (
                      <IconButton
                        onClick={() => void duplicate.run(t)}
                        title="Duplicate to my templates"
                        aria-label={`Duplicate template ${t.name} to my templates`}
                        tone="primary"
                        disabled={duplicate.pending}
                      >
                        <Copy className="w-4 h-4" />
                      </IconButton>
                    )}
                    {!onCatalog && canManage(t) && (
                      <IconButton
                        onClick={() => setEditTarget(t)}
                        title="Edit template"
                        aria-label={`Edit template ${t.name}`}
                        tone="primary"
                      >
                        <Pencil className="w-4 h-4" />
                      </IconButton>
                    )}
                    {!onCatalog && canManage(t) && (
                      <IconButton
                        onClick={() => del.open(t)}
                        title="Delete template"
                        aria-label={`Delete template ${t.name}`}
                        tone="danger"
                      >
                        <Trash2 className="w-4 h-4" />
                      </IconButton>
                    )}
                  </div>
                </div>
                {/* Badges on their own row: beside the name they squeezed it to a word per line. */}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-2xs px-2 py-0.5 rounded bg-surface-muted/50 text-fg-muted">{t.category}</span>
                  {onCatalog && (
                    <span title="Shared with your organization; read-only here — duplicate it to change it">
                      <Badge color="blue" className="text-2xs">{catalogSource(t)}</Badge>
                    </span>
                  )}
                  {/* The one visibility ladder (tint and who it reaches), as every other surface reads it. */}
                  <span title={`${visibilityRung(t.visibility)?.label ?? t.visibility} — ${visibilityRung(t.visibility)?.meaning ?? 'unknown visibility'}`}>
                    <Badge color={visibilityColor(t.visibility)} className="text-2xs">{t.visibility}</Badge>
                  </span>
                </div>
                {t.description && <p className="mt-1 text-sm text-fg-muted line-clamp-3">{t.description}</p>}
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
                  <span>{(t.inputs?.length ?? 0)} input{(t.inputs?.length ?? 0) === 1 ? '' : 's'}</span>
                  {(t.usageCount ?? 0) > 0 && (
                    <span title={onCatalog ? 'Pipelines in your organization made from this template' : 'Live pipelines made from this template'}>
                      · used by {t.usageCount}{onCatalog ? ' of your' : ''} pipeline{t.usageCount === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
                {onCatalog && (pluginChecks?.[t.id]?.missing.length ?? 0) > 0 && (
                  <p className="mt-1.5 text-xs text-warning-strong" data-testid="missing-plugins" title={pluginChecks![t.id]!.missing.join(', ')}>
                    Needs {pluginChecks![t.id]!.missing.length} plugin{pluginChecks![t.id]!.missing.length === 1 ? '' : 's'} your organization doesn&apos;t have yet:{' '}
                    {pluginChecks![t.id]!.missing.map((name, i) => (
                      <span key={name}>
                        {i > 0 && ', '}
                        <Link href={`/dashboard/plugins?tab=catalog&q=${encodeURIComponent(name)}`} className="font-mono underline hover:text-fg">{name}</Link>
                      </span>
                    ))}
                  </p>
                )}
                <div className="mt-auto pt-3">
                  <Button onClick={() => openInstantiate(t)} disabledReason={canCreatePipeline ? undefined : 'Requires pipelines:write'} className="w-full">
                    <Sparkles className="w-4 h-4 mr-1.5" /> Use template
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </ResourceList>
        </>
        )}
      </div>

      {selected && (
        <Modal title={`Use “${selected.name}”`} onClose={() => (submitting ? undefined : setSelected(null))} maxWidth="max-w-lg" footer={modalFooter}>
          <div className="space-y-4">
            <FormField label="Project *" id={`${uid}-project`} error={projectError ?? undefined}>
              <Input value={project} onChange={(e) => setProject(e.target.value)} placeholder="my-service" disabled={submitting} />
            </FormField>
            <FormField label="Organization" id={`${uid}-organization`} hint="Your organization's pipeline name. Every pipeline it creates is named after it; it can't be changed.">
              <Input value={organization ?? ''} readOnly placeholder="Loading…" />
            </FormField>
            <FormField label="Pipeline name" id={`${uid}-pipeline-name`} error={nameError ?? undefined} hint="Optional. Left empty, it is derived from the organization and project.">
              <Input value={pipelineName} onChange={(e) => setPipelineName(e.target.value)} placeholder={derivedPipelineNamePreview(organization ?? '', project)} disabled={submitting} />
            </FormField>
            <div>
              <label htmlFor="tpl-pipeline-visibility" className="block text-sm font-medium text-fg-muted mb-1">Pipeline visibility</label>
              <VisibilitySelect
                id="tpl-pipeline-visibility"
                value={pipelineVisibility}
                onChange={setPipelineVisibility}
                canPublish={canPublishPipeline}
                disabled={submitting}
              />
              <p className="text-xs text-fg-subtle mt-1">{visibilityHint(canPublishPipeline, 'pipelines:publish')}</p>
            </div>

            {(selected.inputs?.length ?? 0) > 0 && (
              <div className="pt-2 border-t border-default space-y-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-fg-subtle">Template inputs</h4>
                {selected.inputs.map((inp) => (
                  <div key={inp.name}>
                    <label htmlFor={`tpl-input-${inp.name}`} className="block text-sm font-medium text-fg-muted mb-1">
                      {inp.label || inp.name}
                      {inp.required && inp.default === undefined && <span className="text-danger"> *</span>}
                    </label>
                    {inp.description && <p className="text-xs text-fg-subtle mb-1">{inp.description}</p>}
                    {inp.type === 'boolean' ? (
                      <Checkbox
                        id={`tpl-input-${inp.name}`}
                        checked={Boolean(inputValues[inp.name])}
                        onChange={(e) => setInputValues((s) => ({ ...s, [inp.name]: e.target.checked }))}
                        disabled={submitting}
                        className="h-4 w-4"
                      />
                    ) : inp.options && inp.options.length > 0 ? (
                      <Select
                        id={`tpl-input-${inp.name}`}
                        value={String(inputValues[inp.name] ?? '')}
                        onChange={(e) => setInputValues((s) => ({ ...s, [inp.name]: e.target.value }))}
                        disabled={submitting}
                      >
                        <option value="">Select…</option>
                        {inp.options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </Select>
                    ) : (
                      <Input
                        id={`tpl-input-${inp.name}`}
                        type={inp.type === 'number' ? 'number' : 'text'}
                        value={String(inputValues[inp.name] ?? '')}
                        onChange={(e) => setInputValues((s) => ({ ...s, [inp.name]: e.target.value }))}
                        placeholder={/repo|git|url/i.test(inp.name) ? 'https://github.com/owner/repo' : undefined}
                        disabled={submitting}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}

      {showCreate && canWrite && (
        <CreateTemplateModal
          canPublish={canPublish}
          onClose={() => setShowCreate(false)}
          onCreated={fetchAll}
        />
      )}

      {showImport && canWrite && (
        <ImportTemplateModal
          canPublish={canPublish}
          onClose={() => setShowImport(false)}
          onImported={fetchAll}
        />
      )}

      {editTarget && (
        <EditTemplateModal
          template={editTarget}
          canPublish={canPublish}
          onClose={() => setEditTarget(null)}
          onSaved={fetchAll}
        />
      )}

      {del.target && (
        <DeleteConfirmModal
          title="Delete template"
          itemName={del.target.name}
          loading={del.loading}
          onConfirm={() => void del.confirm()}
          onCancel={() => (del.loading ? undefined : del.close())}
        >
          {(del.target.usageCount ?? 0) > 0 && (
            <p className="text-sm text-warning-strong" data-testid="delete-template-usage">
              {del.target.usageCount} pipeline{del.target.usageCount === 1 ? ' was' : 's were'} made from this template. They keep working, but will no longer be told when it changes.
            </p>
          )}
        </DeleteConfirmModal>
      )}
    </DashboardLayout>
  );
}
