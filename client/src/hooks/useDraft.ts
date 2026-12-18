import { useCallback, useEffect, useState, type SetStateAction } from "react";

/**
 * An edit form over server data. A refetch (tab focus, another save) replaces the form only while it has no
 * unsaved edits; opening another record (`key`) always replaces it. Dates in query data give every refetch a
 * new object, so comparing by reference would wipe edits; values are compared as JSON instead.
 */
export type DraftState<T> = { key: unknown; source: string; baseline: T; draft: T };

export function initialDraft<T>(key: unknown, source: T): DraftState<T> {
  return { key, source: JSON.stringify(source), baseline: source, draft: source };
}

export const isDirty = <T,>(state: DraftState<T>) => JSON.stringify(state.draft) !== JSON.stringify(state.baseline);

export function syncDraft<T>(state: DraftState<T>, key: unknown, source: T): DraftState<T> {
  if (key !== state.key) return initialDraft(key, source);
  const json = JSON.stringify(source);
  if (json === state.source) return state;
  return isDirty(state) ? { ...state, source: json, baseline: source } : { key, source: json, baseline: source, draft: source };
}

/** After a successful save the draft is what the server now holds: the next refetch may replace it. */
export const markDraftSaved = <T,>(state: DraftState<T>): DraftState<T> => ({ ...state, baseline: state.draft });

export function useDraft<T>(key: unknown, source: T) {
  const [state, setState] = useState(() => initialDraft(key, source));
  const sourceJson = JSON.stringify(source);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- source is tracked by its JSON
  useEffect(() => setState((current) => syncDraft(current, key, source)), [key, sourceJson]);
  const setDraft = useCallback((next: SetStateAction<T>) => setState((current) => ({ ...current, draft: typeof next === "function" ? (next as (value: T) => T)(current.draft) : next })), []);
  const markSaved = useCallback(() => setState(markDraftSaved), []);
  return [state.draft, setDraft, markSaved, isDirty(state)] as const;
}
