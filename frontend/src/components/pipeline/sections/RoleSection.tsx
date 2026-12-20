import { FormBuilderState } from '@/types/form-types';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { Checkbox } from '@/components/ui/Checkbox';
import CollapsibleSection from '../editors/CollapsibleSection';

/** Props for {@link RoleSection}. */
interface RoleSectionProps {
  role: FormBuilderState['role'];
  onTypeChange: (type: FormBuilderState['role']['type']) => void;
  onFieldChange: (field: 'roleArn' | 'roleName' | 'oidcProviderArn' | 'oidcIssuer' | 'oidcClientIds' | 'oidcConditions' | 'oidcDescription', value: string) => void;
  onMutableChange: (mutable: boolean) => void;
  disabled?: boolean;
  errors?: Record<string, string>;
}

type RoleType = FormBuilderState['role']['type'];

const ROLE_TYPE_LABELS = {
  none: 'None',
  roleArn: 'Role ARN',
  roleName: 'Role name',
  oidc: 'OIDC (GitHub Actions, GitLab CI, etc.)',
} as const satisfies Record<RoleType, string>;
const ROLE_TYPES = Object.keys(ROLE_TYPE_LABELS) as RoleType[];

/** Whether CDK may add policies to the imported role. */
function MutableCheckbox({ id, checked, onChange, disabled }: {
  id: string;
  checked: boolean;
  onChange: (mutable: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center">
      <Checkbox
        id={id}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="h-4 w-4 text-brand focus:ring-[color:var(--pb-ring)]"
      />
      <label htmlFor={id} className="ml-2 text-sm text-fg-muted">Mutable</label>
    </div>
  );
}

/**
 * Collapsible section for configuring the IAM role used by the pipeline.
 *
 * Supports four modes: none, explicit role ARN, role by name,
 * and OIDC federated role (e.g. GitHub Actions).
 */
export default function RoleSection({
  role, onTypeChange, onFieldChange, onMutableChange, disabled, errors = {},
}: RoleSectionProps) {
  return (
    <CollapsibleSection title="IAM Role" hasContent={role.type !== 'none'}>
      <div className="mt-3 space-y-3">
        <FormField label="Role type">
          <Select
            value={role.type}
            onChange={(e) => onTypeChange(e.target.value as FormBuilderState['role']['type'])}
            disabled={disabled}
          >
            {ROLE_TYPES.map((type) => <option key={type} value={type}>{ROLE_TYPE_LABELS[type]}</option>)}
          </Select>
        </FormField>

        {role.type === 'roleArn' && (
          <div className="space-y-3 pl-4 border-l-2 border-default">
            <FormField label="Role ARN *" error={errors['role.roleArn']}>
              <Input
                type="text"
                value={role.roleArn}
                onChange={(e) => onFieldChange('roleArn', e.target.value)}
                placeholder="arn:aws:iam::123456789:role/MyRole"
                disabled={disabled}
              />
            </FormField>
            <MutableCheckbox id="roleArnMutable" checked={role.mutable} onChange={onMutableChange} disabled={disabled} />
          </div>
        )}

        {role.type === 'roleName' && (
          <div className="space-y-3 pl-4 border-l-2 border-default">
            <FormField label="Role name *" error={errors['role.roleName']}>
              <Input
                type="text"
                value={role.roleName}
                onChange={(e) => onFieldChange('roleName', e.target.value)}
                placeholder="MyPipelineRole"
                disabled={disabled}
              />
            </FormField>
            <MutableCheckbox id="roleNameMutable" checked={role.mutable} onChange={onMutableChange} disabled={disabled} />
          </div>
        )}

        {role.type === 'oidc' && (
          <div className="space-y-3 pl-4 border-l-2 border-default">
            <p className="text-xs text-fg-muted">
              Create a role trusted by an OIDC identity provider (e.g. GitHub Actions, GitLab CI).
              Provide either an existing provider ARN or an issuer URL to create a new one.
            </p>

            <FormField label="Provider ARN" error={errors['role.oidcProviderArn']}>
              <Input
                type="text"
                value={role.oidcProviderArn}
                onChange={(e) => onFieldChange('oidcProviderArn', e.target.value)}
                placeholder="arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
                disabled={disabled || !!role.oidcIssuer}
              />
            </FormField>

            <div className="text-center text-xs text-fg-subtle">— or —</div>

            <FormField label="Issuer URL">
              <Input
                type="text"
                value={role.oidcIssuer}
                onChange={(e) => onFieldChange('oidcIssuer', e.target.value)}
                placeholder="https://token.actions.githubusercontent.com"
                disabled={disabled || !!role.oidcProviderArn}
              />
            </FormField>

            <FormField label="Client IDs (comma-separated)">
              <Input
                type="text"
                value={role.oidcClientIds}
                onChange={(e) => onFieldChange('oidcClientIds', e.target.value)}
                placeholder="sts.amazonaws.com"
                disabled={disabled}
              />
            </FormField>

            <FormField label="Trust policy conditions (key=value, one per line) *" error={errors['role.oidcConditions']}>
              <Textarea
                value={role.oidcConditions}
                onChange={(e) => onFieldChange('oidcConditions', e.target.value)}
                placeholder={"token.actions.githubusercontent.com:sub=repo:my-org/my-repo:ref:refs/heads/main\ntoken.actions.githubusercontent.com:aud=sts.amazonaws.com"}
                disabled={disabled}
                rows={3}
                className="font-mono text-xs"
              />
            </FormField>

            <FormField label="Role name (optional)">
              <Input
                type="text"
                value={role.roleName}
                onChange={(e) => onFieldChange('roleName', e.target.value)}
                placeholder="Optional custom role name"
                disabled={disabled}
              />
            </FormField>

            <FormField label="Description (optional)">
              <Input
                type="text"
                value={role.oidcDescription}
                onChange={(e) => onFieldChange('oidcDescription', e.target.value)}
                placeholder="OIDC role for GitHub Actions CI/CD"
                disabled={disabled}
              />
            </FormField>
          </div>
        )}
      </div>
    </CollapsibleSection>
  );
}
