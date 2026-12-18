// Reading data that could be anything: an answer of Twitch or YouTube, a file, a request, an error.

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
