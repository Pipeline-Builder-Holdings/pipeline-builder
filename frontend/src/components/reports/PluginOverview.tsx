import { Puzzle } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { Card } from '@/components/ui/Card';
import { SectionHeading, StatCardSkeleton } from './ReportHelpers';
import { StatCard } from '@/components/ui/StatCard';
import type { PluginSummary, PluginDistribution } from './types';

/** Sum the distribution's counts per value of one of its columns. */
function countBy(distribution: PluginDistribution[], key: 'plugin_type' | 'compute_type'): Record<string, number> {
  return distribution.reduce<Record<string, number>>((acc, d) => { acc[d[key]] = (acc[d[key]] || 0) + d.count; return acc; }, {});
}

/** One distribution card: a bar per value, largest first, scaled against `max` (shared by both cards). */
function DistributionCard({ title, counts, max, barClass }: { title: string; counts: Record<string, number>; max: number; barClass: string }) {
  return (
    <Card>
      <SectionHeading>{title}</SectionHeading>
      <div className="space-y-2">
        {Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([value, count]) => (
          <div key={value} className="flex items-center gap-3">
            <span className="text-sm text-fg w-36 truncate">{value}</span>
            <div className="flex-1 h-5 bg-surface-muted rounded overflow-hidden"><div className={`h-full ${barClass} rounded`} style={{ width: `${(count / max) * 100}%` }} /></div>
            <span className="text-xs text-fg-subtle tabular-nums w-8 text-right">{count}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

interface PluginOverviewProps {
  loading: boolean;
  pluginSummary: PluginSummary | null;
  distribution: PluginDistribution[];
}

/** Plugins → Overview tab: inventory summary + type/compute distribution bars. */
export function PluginOverview({ loading, pluginSummary, distribution }: PluginOverviewProps) {
  const hasPluginOverview = pluginSummary !== null;
  const typeDistribution = countBy(distribution, 'plugin_type');
  const computeDistribution = countBy(distribution, 'compute_type');
  const maxDistCount = Math.max(1, ...Object.values(typeDistribution), ...Object.values(computeDistribution));

  if (loading && !hasPluginOverview) return <StatCardSkeleton count={6} />;
  if (!loading && !hasPluginOverview) return <EmptyState icon={Puzzle} title="No plugin data yet" description="No plugins in this window — create and build plugins to see inventory stats and distribution here." illustration="plugins" />;
  if (!pluginSummary) return null;

  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        {[
          { label: 'Total', value: pluginSummary.total },
          { label: 'Active', value: pluginSummary.active },
          { label: 'Inactive', value: pluginSummary.inactive },
          { label: 'Public', value: pluginSummary.public },
          { label: 'Org', value: pluginSummary.org },
          { label: 'Private', value: pluginSummary.private },
        ].map((s) => (
          <StatCard key={s.label} label={s.label} value={s.value} />
        ))}
      </div>
      {Object.keys(typeDistribution).length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <DistributionCard title="By plugin type" counts={typeDistribution} max={maxDistCount} barClass="bg-blue-500/70" />
          <DistributionCard title="By compute type" counts={computeDistribution} max={maxDistCount} barClass="bg-purple-500/70" />
        </div>
      )}
    </>
  );
}
