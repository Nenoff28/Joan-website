/**
 * Stores an entry in a map whose keys come from visitors (search text, filters, addresses, IPs) without letting it
 * grow forever: when full it first drops expired entries, then the oldest ones.
 */
export function setBounded<K, V extends { expiresAt: number }>(map: Map<K, V>, key: K, value: V, maxEntries: number, now = Date.now()) {
  map.delete(key);
  if (map.size >= maxEntries) map.forEach((entry, entryKey) => { if (entry.expiresAt <= now) map.delete(entryKey); });
  while (map.size >= maxEntries) map.delete(map.keys().next().value as K);
  map.set(key, value);
}
