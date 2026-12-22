import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { makeAnilistImportContext } from '../../lib/importers/anilist/context';
import { mapMediaRow } from '../../lib/importers/anilist/mappers';
import { RoundEndpointsRow } from '../RoundEndpointsRow';

function anime(id: number, title: string) {
  return mapMediaRow({
    id, type: 'ANIME', title: { english: title, romaji: title, native: title },
    coverImage: null, format: 'TV', status: 'FINISHED', episodes: null, chapters: null,
    startDate: null, endDate: null, season: null, seasonYear: null, meanScore: null,
    favourites: null, countryOfOrigin: 'JP', genres: [], synonyms: [], studios: null, tags: [],
  }, Date.now());
}

it('opens details for the selected setup endpoint, including after a swap, but not during play', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const start = { ...anime(1, 'Cowboy Bebop'), cover_image: '/bebop.jpg' };
  const goal = anime(20, 'Naruto');
  const props = {
    importCtx: makeAnilistImportContext(),
    onSelectStart: vi.fn(), onSelectGoal: vi.fn(), onEndpointError: vi.fn(),
    onRandomStart: vi.fn(), onRandomGoal: vi.fn(), onSwap: vi.fn(), swapDisabled: false,
    onOpenMedia: vi.fn(),
  };
  const buttons = () => container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  try {
    act(() => root.render(
      <RoundEndpointsRow {...props} phase="setup" startMedia={start} goalMedia={null} />,
    ));
    expect(buttons()).toHaveLength(1);
    const poster = container.querySelector('.anime-to-anime-endpoint-poster');
    expect(poster?.querySelector('a img')).toBeTruthy();
    expect(poster?.querySelector(':scope > button')).toBe(buttons()[0]);
    buttons()[0].click();
    expect(props.onOpenMedia).toHaveBeenCalledWith(1, 'Cowboy Bebop');

    act(() => root.render(
      <RoundEndpointsRow {...props} phase="setup" startMedia={goal} goalMedia={start} />,
    ));
    expect(buttons()).toHaveLength(2);
    buttons()[0].click();
    expect(props.onOpenMedia).toHaveBeenLastCalledWith(20, 'Naruto');
    buttons()[1].click();
    expect(props.onOpenMedia).toHaveBeenLastCalledWith(1, 'Cowboy Bebop');
    expect(props.onSelectStart).not.toHaveBeenCalled();
    expect(props.onSelectGoal).not.toHaveBeenCalled();

    act(() => root.render(
      <RoundEndpointsRow {...props} phase="play" startMedia={goal} goalMedia={start} />,
    ));
    expect(buttons()).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
