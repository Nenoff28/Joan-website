const LEGACY_OPTION = /(?:^|[|\r\n])\s*(?:radio|select|checkbox|text|textarea|date|time|datetime|default):/i;
export const isLegacyOption = (line: string) => LEGACY_OPTION.test(line);
const isProtected = (row: unknown) => typeof row !== "string" || isLegacyOption(row);

export function protectedFeatureRows(raw: string): unknown[] {
  let rows: unknown;
  try { rows = JSON.parse(raw); }
  catch {
    if (isLegacyOption(raw)) throw new Error("Архивните продуктови варианти са в неразпознат формат.");
    return [];
  }
  if (!Array.isArray(rows)) throw new Error("Неразпознат формат на продуктовите характеристики.");
  return rows.filter(isProtected);
}

export function restoreEditorialFeatures(current: string, backup: string): string {
  const currentOptions = protectedFeatureRows(current);
  const backupOptions = protectedFeatureRows(backup);
  const backupRows: unknown[] = JSON.parse(backup);
  if (JSON.stringify(currentOptions) === JSON.stringify(backupOptions)) return backup;
  return JSON.stringify([...currentOptions, ...backupRows.filter(row => !isProtected(row))]);
}
