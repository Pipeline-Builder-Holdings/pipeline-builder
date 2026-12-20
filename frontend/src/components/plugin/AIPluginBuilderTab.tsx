// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useEffect, useEffectEvent, useId } from 'react';
import { Sparkles, Rocket } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { FormField } from '@/components/ui/FormField';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import { BuildShapeFields } from './BuildShapeFields';
import { ReplaceDraftDialog } from '@/components/pipeline/ReplaceDraftDialog';
import { BuildCostHint, buildCreditsBlocked } from '@/components/ui/BuildCostHint';
import { useOwnQuota } from '@/hooks/useOwnQuota';
import type { BuildClass, BuildSize } from '@pipeline-builder/api-core/build-catalog';
import { Textarea } from '@/components/ui/Textarea';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { AiProviderModelPicker } from '@/components/ui/AiProviderModelPicker';
import { AIServedBy } from '@/components/ui/AIServedBy';
import { AIQuotaHint } from '@/components/ui/AIQuotaHint';
import { useAIQuota } from '@/hooks/useAIQuota';
import { aiKeySource, aiQuotaBlocked } from '@/lib/ai-quota';
import { useAIProviders } from '@/hooks/useAIProviders';
import { useAiStreamGeneration } from '@/hooks/useAiStreamGeneration';
import { useBuildStatus } from '@/hooks/useBuildStatus';
import { BuildFailureMessage } from './BuildFailureMessage';
import { BuildLog } from './BuildLog';
import api from '@/lib/api';
import { ApiError } from '@/lib/api/errors';
import { AI_MAX_PROMPT_LENGTH, formatError, formatJSON } from '@/lib/constants';
import type { PluginGenerationDone, SimilarPlugin, Visibility } from '@/types';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';
import { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';

/** Props for the AIPluginBuilderTab component. */
interface AIPluginBuilderTabProps {
  /** `plugins:publish` — required for the `public` rung of the visibility ladder. */
  canPublish: boolean;
  /** Callback when a plugin is successfully deployed. */
  onCreated: () => void;
  /** Callback to close the parent modal. */
  onClose: () => void;
  /** Told when a deploy (its request, then its build) starts and stops running,
   *  so the parent keeps this tab — and the build's SSE subscription — mounted. */
  onBuildingChange?: (building: boolean) => void;
  /** Told when the tab starts and stops holding work a close would lose (a prompt or a draft). */
  onDirtyChange?: (dirty: boolean) => void;
}

/** Shape of the AI-generated plugin configuration (without Dockerfile). */
interface GeneratedConfig {
  name: string;
  description?: string;
  version: string;
  pluginType: string;
  computeType: string;
  keywords: string[];
  primaryOutputDirectory?: string;
  installCommands: string[];
  commands: string[];
  env?: Record<string, string>;
}

/**
 * "Similar plugins already exist" hint from the generator's catalog lookup:
 * nudges the user to reuse an existing plugin instead of deploying a duplicate.
 * Renders nothing when the list is empty.
 */
export function SimilarPluginsNotice({ plugins }: { plugins: SimilarPlugin[] }) {
  if (plugins.length === 0) return null;
  return (
    <WarningAlert
      message={
        <>
          Similar plugins already exist:{' '}
          {plugins.map((p, i) => (
            <span key={p.id}>
              {i > 0 && ', '}
              <span className="font-mono font-medium">{p.name}</span>
              {p.category && <span className="text-xs"> ({p.category})</span>}
            </span>
          ))}
          . Consider reusing one of them instead of deploying a duplicate.
        </>
      }
    />
  );
}

/**
 * The catalog's Dockerfile rules the generated Dockerfile breaks (the same
 * static checks `test-plugins.sh` and `pipeline-manager plugin validate` run).
 * Deploying still works — the build doesn't enforce them — but the plugin
 * can't be listed in the directory until they're fixed.
 */
export function DockerfileViolationsNotice({ violations }: { violations: string[] }) {
  if (violations.length === 0) return null;
  return (
    <WarningAlert
      message={
        <>
          The generated Dockerfile breaks {violations.length === 1 ? 'a catalog rule' : `${violations.length} catalog rules`}:
          <ul className="list-disc ml-5 mt-1 space-y-0.5">
            {violations.map((v) => <li key={v} className="text-xs">{v}</li>)}
          </ul>
          <span className="text-xs">Regenerate with a more specific prompt, or fix the Dockerfile before publishing it to the directory.</span>
        </>
      }
    />
  );
}

/** AI-powered plugin builder that generates config and Dockerfile from a natural language prompt. */
export default function AIPluginBuilderTab({ canPublish, onCreated, onClose, onBuildingChange, onDirtyChange }: AIPluginBuilderTabProps) {
  const uid = useId();
  const [prompt, setPrompt] = useState('');
  const [deploying, setDeploying] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);

  // Generated output
  const [generatedConfig, setGeneratedConfig] = useState<GeneratedConfig | null>(null);
  const [generatedDockerfile, setGeneratedDockerfile] = useState<string | null>(null);
  const [similarPlugins, setSimilarPlugins] = useState<SimilarPlugin[]>([]);
  const [dockerfileViolations, setDockerfileViolations] = useState<string[]>([]);
  /** The Dockerfile was edited since generation: its rules are checked again on deploy. */
  const [dockerfileEdited, setDockerfileEdited] = useState(false);
  const [served, setServed] = useState<Pick<PluginGenerationDone<GeneratedConfig>, 'servedBy' | 'usage'> | null>(null);

  // Visibility — `org` is the backend's create default for plugins; `private` is opt-in.
  const [access, setAccess] = useState<Visibility>('org');
  // Build shape, defaulting to what every tier has.
  const [buildClass, setBuildClass] = useState<BuildClass>('standard');
  const [buildSize, setBuildSize] = useState<BuildSize>('1x');

  // Build queue tracking
  const [requestId, setRequestId] = useState<string | null>(null);
  // The org's CPU-credit budget, for the pre-submit cost line and the size
  // gate. Fails open to null, so a failed read never locks a deploy the server
  // would have accepted.
  const { quota: creditQuota } = useOwnQuota('cpuCredits', requestId !== null);

  const { status: buildStatus, events, lastEvent } = useBuildStatus(requestId);

  const ai = useAIProviders(() => api.getPluginAIProviders());
  const { generating, error, preview: streamPreview, setError, setPreview: setStreamPreview, generate } = useAiStreamGeneration();
  // Read on open and after each generation — "N AI calls left" before the click.
  const { quota } = useAIQuota(generating);
  const keySource = aiKeySource(ai);
  const quotaBlocked = aiQuotaBlocked(quota?.summary, keySource);
  const autoClose = useAutoCloseTimer();
  // What became of each generated draft (the AI usage report's acceptance rate).
  const draftOutcome = useAiDraftOutcome();

  // Auto-complete on successful build. Fires on the status transition only;
  // the config name and the parent's callbacks are read as they are now.
  const completeBuild = useEffectEvent(() => {
    setSuccess(`Plugin "${generatedConfig?.name}" deployed successfully!`);
    onCreated();
    autoClose.schedule(onClose, 2000);
  });
  useEffect(() => {
    if (buildStatus === 'completed') completeBuild();
  }, [buildStatus]);

  // A regeneration over an edited Dockerfile asks first.
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const handleGenerate = () => { if (dockerfileEdited) setConfirmRegenerate(true); else void runGenerate(); };

  const runGenerate = async () => {
    if (!prompt.trim()) {
      setError('Please enter a description of your plugin.');
      return;
    }
    if (!ai.ready) {
      setError(ai.missing ?? 'Choose an AI provider and model.');
      return;
    }
    setSuccess(null);
    // What the run replaces, put back if it produces no draft.
    const before = { generatedConfig, generatedDockerfile, similarPlugins, dockerfileViolations, dockerfileEdited, served };
    let produced = false;
    // A new draft starts over: the last deploy's build (its log, its failure) is not this one's.
    setRequestId(null);
    setGeneratedConfig(null);
    setGeneratedDockerfile(null);
    setSimilarPlugins([]);
    setDockerfileViolations([]);
    setDockerfileEdited(false);
    setServed(null);

    await generate<PluginGenerationDone<GeneratedConfig>>({
      stream: (signal) => api.streamPluginGeneration(prompt.trim(), ai.selectedProvider, ai.selectedModel, { ...ai.credentials, signal }),
      onDone: (data) => {
        produced = true;
        setGeneratedConfig(data.config);
        setGeneratedDockerfile(data.dockerfile);
        setSimilarPlugins(data.similarPlugins ?? []);
        setDockerfileViolations(data.dockerfileViolations ?? []);
        setServed({ servedBy: data.servedBy, usage: data.usage });
        setStreamPreview(null);
        draftOutcome.offered('plugin-generate', { config: data.config, dockerfile: data.dockerfile }, data.draftId);
      },
      onSettled: () => {
        setStreamPreview(null);
        if (produced || !before.generatedConfig) return;
        setGeneratedConfig(before.generatedConfig);
        setGeneratedDockerfile(before.generatedDockerfile);
        setSimilarPlugins(before.similarPlugins);
        setDockerfileViolations(before.dockerfileViolations);
        setDockerfileEdited(before.dockerfileEdited);
        setServed(before.served);
      },
    });
  };

  const handleDeploy = async () => {
    if (!generatedConfig || !generatedDockerfile) return;

    setError(null);
    setSuccess(null);
    setRequestId(null);
    setDeploying(true);

    try {
      const response = await api.deployGeneratedPlugin({
        ...generatedConfig,
        dockerfile: generatedDockerfile,
        visibility: access,
        buildClass,
        buildSize,
      });

      // The deploy was accepted (queued or done): the draft was used as generated.
      if ((response.statusCode === 202 && response.data?.requestId) || response.success) {
        draftOutcome.accepted({ config: generatedConfig, dockerfile: generatedDockerfile });
      }
      if (response.statusCode === 202 && response.data?.requestId) {
        // Build queued — start listening for SSE events
        setRequestId(response.data.requestId);
      } else if (response.success) {
        // Fallback: synchronous response
        setSuccess(`Plugin "${generatedConfig.name}" deployed successfully!`);
        onCreated();
        autoClose.schedule(onClose, 2000);
      }
    } catch (err: unknown) {
      // The server lints the Dockerfile and commands again before it reserves
      // anything: a 422 names each broken rule, shown where the generator's were.
      const violations = err instanceof ApiError && err.code === 'PLUGIN_LINT_FAILED' ? err.details?.violations : undefined;
      if (Array.isArray(violations)) {
        setDockerfileViolations(violations.map(String));
        setError('The Dockerfile or commands break the plugin rules listed above. Edit the Dockerfile and deploy again.');
      } else {
        setError(formatError(err, 'Deployment failed'));
      }
    } finally {
      setDeploying(false);
    }
  };

  const isBuilding = requestId !== null && buildStatus === 'building';
  const isWorking = generating || deploying || isBuilding;

  // Queueing or building: the parent must not unmount this tab (a tab switch or
  // Cancel would drop the build's progress and its completion refresh).
  const deployRunning = deploying || isBuilding;
  const reportBuilding = useEffectEvent((building: boolean) => onBuildingChange?.(building));
  useEffect(() => { reportBuilding(deployRunning); }, [deployRunning]);

  const dirty = !success && (!!prompt.trim() || generating || !!generatedConfig);
  const reportDirty = useEffectEvent((value: boolean) => onDirtyChange?.(value));
  useEffect(() => { reportDirty(dirty); }, [dirty]);

  if (ai.loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <LoadingSpinner size="md" className="mr-3" />
        <span className="text-sm text-fg-muted">Loading AI providers...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <AiProviderModelPicker ai={ai} disabled={isWorking} />

      {/* Prompt Input */}
      <div>
        <label className="label" htmlFor={`${uid}-describe-your-plugin`}>Describe your plugin</label>
        <Textarea
          id={`${uid}-describe-your-plugin`}
          value={prompt}
          onChange={(e) => { setPrompt(e.target.value); setError(null); }}
          placeholder={'Example: "A Node.js 20 build plugin that runs npm ci and npm run build. Should support TypeScript and output to the dist directory."'}
          rows={4}
          className="text-sm"
          disabled={isWorking}
          maxLength={AI_MAX_PROMPT_LENGTH}
        />
        <div className="flex items-center justify-between mt-2">
          <p className="text-xs text-fg-muted">
            {prompt.length}/{AI_MAX_PROMPT_LENGTH} characters
          </p>
          <Button
            onClick={handleGenerate}
            disabled={isWorking || ai.aiDisabled || !ai.ready || quotaBlocked || !prompt.trim()}
          >
            {generating ? (
              <>
                <LoadingSpinner size="sm" className="mr-2" label={null} />
                Generating...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4 mr-2" />
                Generate Plugin
              </>
            )}
          </Button>
        </div>
        {!ai.aiDisabled && <AIQuotaHint quota={quota} keySource={keySource} className="mt-2" />}
      </div>

      {/* Error */}
      <ErrorAlert message={error || ai.error} />

      {/* Success */}
      <SuccessAlert message={success} />

      {/* Build failure */}
      {buildStatus === 'failed' && lastEvent && <BuildFailureMessage event={lastEvent} />}

      {/* Build progress log */}
      {requestId && <BuildLog events={events} building={isBuilding} buildingLabel="Building Docker image..." />}

      {/* Streaming Preview */}
      {generating && streamPreview && (
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="label">Generating...</span>
            <span className="text-xs text-brand font-medium flex items-center gap-1">
              <LoadingSpinner size="sm" label={null} /> Streaming...
            </span>
          </div>
          <pre className="input font-mono text-xs overflow-x-auto max-h-60 overflow-y-auto whitespace-pre">
            {streamPreview}
          </pre>
        </div>
      )}

      {/* Announce the outcome of a long build/generation (the config + Dockerfile
          previews stay silent — they'd be read out in full). */}
      <p className="sr-only" role="status" aria-live="polite">
        {generating ? 'Generating plugin…' : isBuilding ? 'Building plugin image…' : generatedConfig ? 'Plugin generated — ready to deploy.' : ''}
      </p>

      {/* Generated Output */}
      {generatedConfig && generatedDockerfile && (
        <div className="space-y-4">
          <SimilarPluginsNotice plugins={similarPlugins} />
          <DockerfileViolationsNotice violations={dockerfileViolations} />
          <AIServedBy servedBy={served?.servedBy} usage={served?.usage} />

          {/* Plugin Config Preview */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="label" id={`${uid}-generated-config`}>Generated plugin configuration</span>
              {dockerfileViolations.length === 0 ? (
                <span className="text-xs text-success font-medium">
                  Ready to deploy
                </span>
              ) : (
                <span className="text-xs text-warning-strong font-medium">
                  Review the Dockerfile
                </span>
              )}
            </div>
            <pre aria-labelledby={`${uid}-generated-config`} className="input font-mono text-xs overflow-x-auto max-h-60 overflow-y-auto whitespace-pre">
              {formatJSON(generatedConfig)}
            </pre>
          </div>

          {/* Dockerfile: editable, so a broken rule can be fixed without regenerating */}
          <div>
            <label className="label" htmlFor={`${uid}-generated-dockerfile`}>Generated Dockerfile</label>
            <Textarea
              id={`${uid}-generated-dockerfile`}
              className="font-mono text-xs"
              rows={Math.min(16, Math.max(6, generatedDockerfile.split('\n').length + 1))}
              spellCheck={false}
              value={generatedDockerfile}
              disabled={isWorking}
              onChange={(e) => { setGeneratedDockerfile(e.target.value); setDockerfileEdited(true); }}
            />
            {dockerfileEdited && (
              <p className="mt-1 text-xs text-fg-muted" data-testid="dockerfile-edited">
                Edited — the plugin rules are checked again when you deploy.
              </p>
            )}
          </div>

          {/* Access Level + Deploy */}
          <div className="border-t border-default pt-4">
            {/* Build shape + what the build will cost, beside the
                deploy control that spends it. */}
            <BuildShapeFields
              tier={creditQuota?.tier}
              buildClass={buildClass}
              buildSize={buildSize}
              onClassChange={setBuildClass}
              onSizeChange={setBuildSize}
              disabled={isWorking}
            />
            <BuildCostHint quota={creditQuota} buildSize={buildSize} className="mt-2" />
            <div className="flex items-center justify-between">
              <FormField label="Visibility" hint={visibilityHint(canPublish, 'plugins:publish', true)}>
                <VisibilitySelect value={access} onChange={setAccess} canPublish={canPublish} disabled={isWorking} />
              </FormField>

              <Button
                onClick={handleDeploy}
                // Deployed (the modal is waiting out its close): a second click would build it again.
                disabled={isWorking || !!success || buildCreditsBlocked(creditQuota?.summary)}
              >
                {deploying || isBuilding ? (
                  <>
                    <LoadingSpinner size="sm" className="mr-2" label={null} />
                    {isBuilding ? 'Building...' : 'Queueing build...'}
                  </>
                ) : (
                  <>
                    <Rocket className="w-4 h-4 mr-2" />
                    Deploy Plugin
                  </>
                )}
              </Button>
            </div>
            <p className="mt-2 text-xs text-fg-muted">
              This will build a Docker image from the generated Dockerfile and save the plugin to your organization.
            </p>
          </div>
        </div>
      )}
      {confirmRegenerate && (
        <ReplaceDraftDialog
          onConfirm={() => { setConfirmRegenerate(false); void runGenerate(); }}
          onCancel={() => setConfirmRegenerate(false)}
        >
          Regenerating replaces this draft with a new one, and the changes you made to its Dockerfile go with it.
        </ReplaceDraftDialog>
      )}
    </div>
  );
}
