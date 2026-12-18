// No way around the type check in any TypeScript file. It reads the code with the TypeScript package and does not search
// the text, so it knows code from words. `bun run check` runs it, and not `npm test`, which must work with nothing installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { files, read } from '../repo-files.ts';

/** The casts that were here before this rule. They go when the pages are ported. Nothing is ever added. */
const STILL_CAST = ['games/rock-paper-scissors/web/src/Stage.tsx: as', 'shared/ui/ChooseGame.tsx: as'];

/** The ways around the type check in a TypeScript source, as "line: what". */
function waysAround(source: string, name = 'source.ts'): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const lineAt = (position: number): number => file.getLineAndCharacterOfPosition(position).line + 1;
  const nameOf = (node: ts.Node): string | undefined => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) return 'any';
    if (ts.isAsExpression(node) && !ts.isConstTypeReference(node.type)) return 'as';
    if (ts.isTypeAssertionExpression(node)) return 'as';
    return ts.isNonNullExpression(node) || (ts.isVariableDeclaration(node) && node.exclamationToken) || (ts.isPropertyDeclaration(node) && node.exclamationToken) ? '!' : undefined;
  };
  const inCode = (node: ts.Node): string[] => {
    const found = nameOf(node);
    const below: string[] = [];
    ts.forEachChild(node, (child) => { below.push(...inCode(child)); });
    return [...(found === undefined ? [] : [`${lineAt(node.getStart(file))}: ${found}`]), ...below];
  };
  const inComments = [...source.matchAll(/(?:\/[/*]+|^[ \t]*\*)\s*@(ts-(?:ignore|expect-error|nocheck))/gm)]
    .map(({ index, 1: comment }) => `${lineAt(index)}: @${comment}`);
  return [...inCode(file), ...inComments];
}

// The comments are put together here, so that this file does not hold one.
const EXAMPLES: readonly (readonly [source: string, found: readonly string[]])[] = [
  ['const a: any = 1;', ['1: any']],
  ['const a: Record<string, any[]> = {};', ['1: any']],
  ['\nconst a = b as string;', ['2: as']],
  ['const a = b as unknown as string;', ['1: as', '1: as']],
  ['const a = <string>b;', ['1: as']],
  ['const a = b!.c;', ['1: !']],
  ['let a!: string;', ['1: !']],
  ['class A { b!: string; }', ['1: !']],
  ['// @ts' + '-ignore\nconst a = 1;', ['1: @ts-ignore']],
  ['/*\n * @ts' + '-ignore */\nconst a = 1;', ['2: @ts-ignore']],
  ['/* @ts' + '-expect-error */ const a = 1;', ['1: @ts-expect-error']],
  ['// @ts' + '-nocheck', ['1: @ts-nocheck']],
  ["const a = ['x'] as const;", []],
  ["const script = 'const a: any = b as string;'; // any, as, !", []],
  ["import { a as b } from './a.ts';", []],
  ['const a = b satisfies string;', []],
  ['const a = !b;', []],
];
for (const [source, found] of EXAMPLES) {
  test(`the check for ways around the types finds ${found.length === 0 ? 'nothing' : found.join(' and ')} in ${JSON.stringify(source)}`, () => {
    assert.deepEqual(waysAround(source), found);
  });
}

test('no TypeScript source has any, a cast, a "!" for "not null" or a comment that turns the type check off', () => {
  const sources = files.filter((file) => /\.[cm]?tsx?$/.test(file));
  const found = sources.flatMap((file) => waysAround(read(file), file).map((way) => `${file}:${way}`));

  assert.ok(sources.length > 16, 'it looked at the files');
  assert.deepEqual(found.map((way) => way.replace(/:\d+: /, ': ')).sort(), STILL_CAST, `found:\n${found.join('\n')}\n`);
});
