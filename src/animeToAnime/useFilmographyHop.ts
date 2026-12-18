import { useCallback, useLayoutEffect, useRef } from 'react';

/** One choice per visit. A lookup from a previous visit cannot advance the round. */
export function useFilmographyHop(visit: object | null) {
  const active = useRef<{ claimed: boolean } | null>(null);
  useLayoutEffect(() => {
    active.current = visit ? { claimed: false } : null;
    return () => { active.current = null; };
  }, [visit]);
  return useCallback(() => {
    const token = active.current;
    if (!token || token.claimed) return null;
    token.claimed = true;
    return () => active.current === token;
  }, []);
}
