export type TagEntry = {
  key: string;
  value: string;
};

export function tagsToEntries(tags: Record<string, string>): TagEntry[] {
  return Object.entries(tags).map(([key, value]) => ({ key, value }));
}

export function entriesToTags(entries: TagEntry[]): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const entry of entries) {
    const key = entry.key.trim();
    const value = entry.value.trim();
    if (key && value) {
      tags[key] = value;
    }
  }
  return tags;
}
