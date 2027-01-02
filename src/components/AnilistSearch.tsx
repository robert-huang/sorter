import { useEffect, useRef, useState } from 'react';
import type { Item } from '../lib/types';
import type { AnilistFavouriteType } from '../lib/importers/anilist/types';
import type { SearchHit } from '../lib/importers/anilist/entitySearch';
import { relabelAnilistItem } from '../lib/importers/anilist/anilistItemLabel';
import { parseAnilistEntityUrl } from '../lib/importers/anilist/parseAnilistEntityUrl';
import { runEntitySearch } from '../lib/importers/anilist/runners';
import { ItemThumb } from './ItemThumb';

interface Props {
  active: boolean;
  includeFormat: boolean;
  existingIds?: Set<string>;
  hiddenRestoreIds?: Set<string>;
  onDraftActivity: () => void;
  onAdd: (items: Item[]) => void;
  staging: boolean;
}

export function AnilistSearch({
  active, includeFormat, existingIds, hiddenRestoreIds, onDraftActivity, onAdd, staging,
}: Props) {
  const [type, setType] = useState<AnilistFavouriteType>('ANIME');
  const [text, setText] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [selected, setSelected] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const query = text.trim();
  const url = parseAnilistEntityUrl(query);

  function search(kind: AnilistFavouriteType, input: string, force: boolean) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    const timer = setTimeout(async () => {
      try {
        await runEntitySearch(kind, input, force, signal, rows => {
          if (!signal.aborted) setHits(rows);
        });
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : 'Search failed.');
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    }, force ? 0 : 300);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }

  useEffect(() => {
    if (active && query) search(type, query, false);
    return () => request.current?.abort();
  }, [active, query, type]);

  if (!active) return null;
  const available = (id: string) => !existingIds?.has(id) || hiddenRestoreIds?.has(id);
  const labelItem = (item: Item) => relabelAnilistItem(item, includeFormat, true);
  const chosen = new Set(selected.map(hit => hit.item.id));
  const addable = selected.filter(hit => available(hit.item.id));
  const visible = new Set(hits.map(hit => hit.item.id));
  const otherSelections = selected.filter(hit => !visible.has(hit.item.id));
  function renderRow(hit: SearchHit) {
    const item = labelItem(hit.item);
    const checked = chosen.has(item.id);
    const duplicate = !available(item.id);
    return (
      <div className={`anilist-start-preview-row${duplicate ? ' anilist-start-preview-row--duplicate' : ''}`} key={item.id}>
        <ItemThumb item={item} className="anilist-start-preview-cover" placeholderClass="" />
        <label className="anilist-search-choice">
          <input
            type="checkbox"
            checked={checked}
            disabled={duplicate && !checked}
            onChange={() => {
              onDraftActivity();
              setSelected(prev => checked ? prev.filter(row => row.item.id !== item.id) : [...prev, hit]);
            }}
          />
          <span className="anilist-start-preview-label">
            {item.label}
            <small>
              {hit.detail}
              {duplicate ? ' · in sort' : hiddenRestoreIds?.has(item.id) ? ' · hidden — will reinsert' : ''}
            </small>
          </span>
        </label>
      </div>
    );
  }
  return (
    <>
      <div className="anilist-start-bar anilist-search">
        <select className="anilist-start-input" aria-label="Search category" value={url?.kind ?? type}
          disabled={!!url}
          onChange={e => {
            setHits([]);
            setType(e.target.value as AnilistFavouriteType);
          }}>
          <option value="ANIME">Anime</option>
          <option value="MANGA">Manga</option>
          <option value="CHARACTERS">Characters</option>
          <option value="STAFF">Staff</option>
          <option value="STUDIOS">Studios</option>
        </select>
        <input type="search" className="anilist-start-input" aria-label="Search AniList"
          placeholder="Title, name, ID or AniList URL" value={text}
          onChange={e => {
            if (e.target.value.trim() !== query) {
              setHits([]);
              setError('');
              setBusy(false);
            }
            setText(e.target.value);
            if (e.target.value.trim()) onDraftActivity();
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (query) search(type, query, true);
            }
          }}
        />
        <button type="button" className="btn" disabled={!query}
          data-tooltip-help data-tooltip="Search AniList even if there are already cached matches."
          onClick={() => search(type, query, true)}>Search AniList</button>
      </div>
      <div className="csv-hint" role="status">
        {error || (busy ? 'Searching…' : !query ? 'Search your cache and AniList. Use quotes for numeric titles like "86".'
          : !hits.length ? 'No matches.' : `${hits.length} match${hits.length === 1 ? '' : 'es'}`)}
      </div>
      {hits.length > 0 && <div className="anilist-start-preview">{hits.map(renderRow)}</div>}
      {selected.length > 0 && (
        <>
          <div className="anilist-start-footer">
            <button type="button" className="btn small" onClick={() => setSelected([])}>Clear selection</button>
            <button type="button" className="btn primary" disabled={!addable.length} onClick={() => {
              onAdd(addable.map(hit => labelItem(hit.item)));
              setSelected([]);
            }}>
              {staging ? `Add ${addable.length} selected to staged` : `Add ${addable.length} to sort`}
            </button>
          </div>
          {otherSelections.length > 0 && (
            <details>
              <summary>Selected from other searches ({otherSelections.length})</summary>
              <div className="anilist-start-preview">{otherSelections.map(renderRow)}</div>
            </details>
          )}
        </>
      )}
    </>
  );
}
