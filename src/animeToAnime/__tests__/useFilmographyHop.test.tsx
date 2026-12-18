import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { useFilmographyHop } from '../useFilmographyHop';

it('accepts one hop per visit and ignores late results after leaving staff', async () => {
  const root = createRoot(document.createElement('div'));
  let claim!: ReturnType<typeof useFilmographyHop>;
  function Panel({ visit }: { visit: object | null }) {
    claim = useFilmographyHop(visit);
    return null;
  }
  const show = (visit: object | null) => flushSync(() => root.render(<Panel visit={visit} />));
  const staff = { staffId: 1 };
  try {
    show(staff);
    const first = claim()!;
    expect(claim()).toBeNull();
    show(staff);
    expect(first()).toBe(true);
    expect(claim()).toBeNull();
    const late = Promise.resolve().then(first);
    show(null);
    expect(claim()).toBeNull();
    show(staff);
    expect(await late).toBe(false);
    expect(claim()!()).toBe(true);
  } finally {
    root.unmount();
  }
});
