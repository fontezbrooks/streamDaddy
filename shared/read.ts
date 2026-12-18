// Reading data that could be anything: an answer of Twitch or YouTube, a file, a request, an error.
// Nothing here throws but expected().

type Path = readonly (string | number)[];

/** Whether it is an object, so that its values can be looked at. They can still be anything. A list is an object too. */
export const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null;

/** The value at this path, or undefined when something on the way is not there. */
export function at(value: unknown, ...path: Path): unknown {
  let found = value;
  for (const key of path) {
    if (typeof found !== 'object' || found === null || !Object.hasOwn(found, key)) return undefined;
    found = Reflect.get(found, key);
  }
  return found;
}

/** The text at this path, or undefined when there is none. */
export function textAt(value: unknown, ...path: Path): string | undefined {
  const found = at(value, ...path);
  return typeof found === 'string' ? found : undefined;
}

/** The list at this path, or an empty one when there is none. */
export function listAt(value: unknown, ...path: Path): readonly unknown[] {
  const found = at(value, ...path);
  return Array.isArray(found) ? found : [];
}

/** What a table of ours has under a name from outside, or undefined. It never finds what every object has, such as `constructor`. */
export const entryOf = <Entry>(table: Readonly<Record<string, Entry>>, name: string): Entry | undefined => (Object.hasOwn(table, name) ? table[name] : undefined);

/** Whether a value from outside is one of a list of ours. */
export const isOneOf = <Item>(list: readonly Item[], value: unknown): value is Item => list.some((item) => item === value);

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** For a value that has to be there. Throws when it is not. */
export function expected<Value>(value: Value, what: string): NonNullable<Value> {
  if (value === undefined || value === null) throw new Error(`Expected ${what}.`);
  return value;
}
