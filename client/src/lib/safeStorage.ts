/**
 * localStorage that never throws. With storage blocked (privacy settings, some in-app browsers) even reading
 * `window.localStorage` throws, which used to take the whole site down through the error boundary.
 */
export function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Writes only a changed value: another tab's `storage` echo then stops here instead of bouncing between tabs. */
export function persistIfChanged(key: string, value: string): boolean {
  try {
    if (window.localStorage.getItem(key) === value) return false;
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Runs `onChange` when another tab changes `key` (the event never fires in the tab that wrote). */
export function onStorageKeyChange(key: string, onChange: () => void) {
  const listener = (event: StorageEvent) => { if (event.key === key || event.key === null) onChange(); };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}
