// Reading data that could be anything: an answer of Twitch or YouTube, a file, a request, an error.
// Nothing here throws but expected().

type Path = readonly (string | number)[];

/** The value at this path, or undefined when something on the way is not there. */
export function at(value: unknown, ...path: Path): unknown {
  let found = value;
  for (const key of path) {
    if (typeof found !== 'object' || found === null || !Object.hasOwn(found, key)) return undefined;
    found = Reflect.get(found, key);
  }
  return found;
}

/** What a table of ours has under a name from outside, or undefined. It never finds what every object has, such as `constructor`. */
export const entryOf = <Entry>(table: Readonly<Record<string, Entry>>, name: string): Entry | undefined => (Object.hasOwn(table, name) ? table[name] : undefined);

/** For a value that has to be there. Throws when it is not. */
export function expected<Value>(value: Value, what: string): NonNullable<Value> {
  if (value === undefined || value === null) throw new Error(`Expected ${what}.`);
  return value;
}
