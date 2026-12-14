import { ChevronDown, ChevronUp } from 'lucide-react';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { WarningAlert } from '@/components/ui/WarningAlert';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { AIDisabledNotice } from '@/components/ui/AIServedBy';
import { acceptsApiKey, getProviderSourceLabel, OPENAI_COMPATIBLE_PROVIDER_ID, routesViaAskAgent } from '@/lib/ai-constants';
import type { UseAIProvidersResult } from '@/hooks/useAIProviders';

/** Props for the {@link AiProviderModelPicker} component. */
interface AiProviderModelPickerProps {
  /** Provider/model selection state from the {@link useAIProviders} hook. */
  ai: UseAIProvidersResult;
  /** Whether the picker inputs should be disabled. */
  disabled?: boolean;
}

/**
 * Shared provider/model selector with a collapsible custom-API-key override.
 *
 * Renders a Provider `<Select>` over `ai.providers`, a Model `<Select>` over
 * `ai.currentModels`, and the API-key override toggle whose copy adapts to the
 * selected provider's source (`none` / `org` / `server`). A provider that takes
 * no key ({@link acceptsApiKey}: the `local` entry — the self-hosted "Local
 * model" — the self-hosted provider itself, and keyless Amazon Bedrock) shows a
 * short note saying how it authenticates instead. Used by all three AI
 * generation tabs (prompt, git-url, plugin) to keep the picker UX identical.
 *
 * While the organization's AI switch is off it renders the locked notice INSTEAD
 * of the picker — every consumer then also disables its generate button on
 * `ai.aiDisabled`, so there is no control left that can only fail.
 */
export function AiProviderModelPicker({ ai, disabled }: AiProviderModelPickerProps) {
  if (ai.aiDisabled) return <AIDisabledNotice />;
  const providerName = ai.providers.find((p) => p.id === ai.selectedProvider)?.name;
  return (
    <>
      {/* A provider-fetch failure must not read as the plausible-looking "no
          providers configured" empty state. Shown here (not in each of the
          three tabs) so every consumer of the hook reports it identically. */}
      {ai.error && <ErrorAlert message={ai.error} className="mb-4" />}
      {/* Provider and Model Selection */}
      {/* One column on a phone: two selects of long provider/model names
          side by side at 390px truncate both. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FormField label="Provider">
          <Select
            value={ai.selectedProvider}
            onChange={(e) => ai.setSelectedProvider(e.target.value)}
            disabled={disabled}
          >
            {ai.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={p.unavailable}>
                {p.name} — {getProviderSourceLabel(p)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Model">
          <Select
            value={ai.selectedModel}
            onChange={(e) => ai.setSelectedModel(e.target.value)}
            disabled={disabled}
          >
            {ai.currentModels.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </Select>
        </FormField>
      </div>

      {/* Neither route can serve the Local model (the Ask agent failed its check
          and no local provider is configured), so another provider was selected. */}
      {ai.localModelUnavailable && <WarningAlert message={ai.localModelUnavailable} />}

      {/* No per-request key for these: the Local model (the Ask agent's
          delegated generation can't forward one, and the local provider is
          keyless), the self-hosted provider, and Bedrock (the platform's AWS
          role). A field here would take a key that is ignored — or forwarded
          to an endpoint it was never meant for. */}
      {ai.currentSource === 'local' ? (
        <p className="text-xs text-fg-muted">
          {routesViaAskAgent(ai.selectedProvider)
            ? 'Runs on your self-hosted model, drafted with your platform docs. Review the result before creating.'
            : 'Runs on your self-hosted model. Review the result before creating.'}
        </p>
      ) : ai.selectedProvider && !acceptsApiKey(ai.selectedProvider) ? (
        <p className="text-xs text-fg-muted">
          {ai.selectedProvider === OPENAI_COMPATIBLE_PROVIDER_ID
            ? 'Uses this deployment\'s self-hosted model — no key.'
            : 'Uses the platform\'s AWS role — no key.'}
        </p>
      ) : (
        <div>
          <button
            type="button"
            onClick={() => ai.setShowKeyOverride(!ai.showKeyOverride)}
            aria-expanded={ai.showKeyOverride}
            className="flex items-center text-xs text-fg-muted hover:text-fg"
          >
            {ai.showKeyOverride ? <ChevronUp className="w-3 h-3 mr-1" /> : <ChevronDown className="w-3 h-3 mr-1" />}
            {ai.currentSource === 'none' ? 'Enter API key' : 'Use custom API key'}
          </button>
          {ai.showKeyOverride && (
            <div className="mt-2">
              <Input
                type="password"
                autoComplete="off"
                aria-label={providerName ? `API key for ${providerName}` : 'API key'}
                value={ai.customApiKey}
                onChange={(e) => ai.setCustomApiKey(e.target.value)}
                placeholder={
                  ai.currentSource === 'none'
                    ? 'Enter API key for this provider'
                    : ai.currentSource === 'org' ? 'Leave empty to use organization key' : 'Leave empty to use server key'
                }
                className="text-sm"
                disabled={disabled}
              />
              <p className="text-xs text-fg-subtle mt-1">
                {ai.currentSource === 'none'
                  ? 'An API key is required to use this provider.'
                  : `Overrides the ${ai.currentSource === 'org' ? 'organization' : 'server'} key for this request only.`}
              </p>
            </div>
          )}
        </div>
      )}
    </>
  );
}
