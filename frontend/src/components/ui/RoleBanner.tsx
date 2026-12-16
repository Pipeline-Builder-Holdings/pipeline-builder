/**
 * Props for the RoleBanner component.
 *
 * The banner warns a platform operator that what they are looking at spans
 * every tenant — a fact about SCOPE, not visible from the data itself. It makes
 * no claim about CAPABILITY (the coarse role label grants nothing; permissions
 * come only from Roles): a page that needs to say what the viewer may do says
 * it on the control.
 */
interface RoleBannerProps {
  /** Whether the user is a system-level admin — the only case this renders. */
  isSuperAdmin: boolean;
  /** Plural resource name shown in the banner message (e.g. "pipelines", "plugins") */
  resourceName: string;
  /** Visual size, matching the rest of the primitive UI library. */
  size?: 'sm' | 'md' | 'lg';
  /** Extra classes appended to the root container. */
  className?: string;
}

const BANNER_STYLE =
  'bg-purple-50 dark:bg-purple-900/20 border-purple-200/60 dark:border-purple-800/60 text-purple-700 dark:text-purple-300';

const SIZE_CLASSES: Record<NonNullable<RoleBannerProps['size']>, { container: string; text: string }> = {
  sm: { container: 'p-3', text: 'text-xs' },
  md: { container: 'p-4', text: 'text-sm' },
  lg: { container: 'p-5', text: 'text-base' },
};

/**
 * Cross-tenant scope warning. Renders for a platform operator and nobody else —
 * for every other viewer the list already shows exactly what they may see, and
 * a banner restating their role label told them nothing they could act on.
 */
export function RoleBanner({
  isSuperAdmin,
  resourceName,
  size = 'md',
  className = '',
}: RoleBannerProps) {
  if (!isSuperAdmin) return null;

  const sizeClasses = SIZE_CLASSES[size];

  return (
    <div className={`mb-6 rounded-xl border ${sizeClasses.container} ${BANNER_STYLE} ${className}`}>
      <p className={sizeClasses.text}>
        System Admin: Viewing all {resourceName} across all organizations.
      </p>
    </div>
  );
}
