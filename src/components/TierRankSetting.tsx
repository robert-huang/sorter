import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { readSettings, updateSettings } from '../lib/storage';
import type { Tier } from '../lib/tiers';

const TierRankContext = createContext({ enabled: false, toggle: () => {} });

export function TierRankProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(() => readSettings().showTierRanks === true);
  const value = useMemo(() => ({
    enabled,
    toggle() {
      setEnabled(!enabled);
      updateSettings({ showTierRanks: !enabled });
    },
  }), [enabled]);
  return <TierRankContext.Provider value={value}>{children}</TierRankContext.Provider>;
}

export function TierRankSetting() {
  const { enabled, toggle } = useContext(TierRankContext);
  return (
    <label className="settings-item checkbox" data-tooltip-help data-tooltip="Show the rank within each tier first, followed by the overall rank in parentheses.">
      <input type="checkbox" checked={enabled} onChange={toggle} />{' '}
      Show rank within tier
    </label>
  );
}

export function useRankLabel(tiers?: readonly Tier[]) {
  const { enabled } = useContext(TierRankContext);
  const ranks = useMemo(() => enabled
    ? tiers?.flatMap(({ count }) => Array.from({ length: count }, (_, i) => i + 1))
    : undefined, [enabled, tiers]);
  return (index: number, suffix = '') => {
    const rank = ranks?.[index];
    if (rank === undefined) return `${index + 1}${suffix}`;
    return (
      <span className="tier-rank" data-tooltip={`Tier rank: ${rank} · Overall rank: ${index + 1}`}>
        {rank} <small>({index + 1})</small>
      </span>
    );
  };
}
