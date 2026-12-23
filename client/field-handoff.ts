// A key pasted in a secret row's Reply moves to that row's own field in one press (a-reply-never-carries-a-secret).
// Straight from one field to the other: nothing here holds the value.
const fields = new Map<string, Set<(value: string) => void>>();

/** The row's field listens under its item id (`<source>/<key>`). */
export function onFieldValue(id: string, take: (value: string) => void): () => void {
  const set = fields.get(id) ?? new Set();
  fields.set(id, set.add(take));
  return () => { set.delete(take); if (!set.size && fields.get(id) === set) fields.delete(id); };
}
/** Fills every drawn field of the item; false when none is on screen. */
export function putInField(id: string, value: string): boolean {
  const set = fields.get(id);
  if (!set?.size) return false;
  for (const take of set) take(value);
  return true;
}
