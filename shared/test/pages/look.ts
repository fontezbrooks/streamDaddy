// What a page looks like, as lines of text that can be compared: one line for each element, with its text, its classes
// and the styles that matter. The same on every computer: nothing here depends on how wide the letters of a font are.
import type { Page } from 'playwright-core';

/** Styles an element takes over from the one around it. Written where they change. */
const INHERITED = [
  'color', 'font-family', 'font-size', 'font-weight', 'letter-spacing', 'line-height', 'text-align', 'text-transform', 'text-shadow',
  'white-space', 'list-style-type', 'visibility', 'fill', 'stroke', 'stroke-width',
];

/** Styles of the element alone. Written where they are not what they are with no stylesheet. Sizes are as the stylesheet gives them, not as they came out. */
const OWN = [
  'display', 'position', 'overflow-x', 'text-overflow', 'opacity', 'transform', 'width', 'height', 'min-width', 'min-height', 'max-width',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'row-gap', 'column-gap', 'grid-template-columns', 'flex-direction', 'flex-wrap', 'flex-grow', 'justify-content', 'align-items',
  'background-color', 'background-image', 'border-top-style', 'border-top-width', 'border-top-left-radius', 'text-decoration-line', 'animation-name',
];

/** What a ::before can show here: the panel behind the overlay of rock paper scissors. */
const BEFORE = ['position', 'background-color', 'border-top-color', 'border-top-style', 'border-top-width', 'border-top-left-radius'];

/** How a page looks now. Every animation is taken to its end first. */
export function look(page: Page): Promise<string[]> {
  return page.evaluate(({ inherited, own, before }) => {
    // Times differ from run to run, so a clock is written as M:SS and the start of the fist pump is left out.
    const withoutTimes = (text: string): string => text.replace(/\d+:\d\d/g, 'M:SS').replace(/(--rps-delay:\s*)[^;]+/, '$1…');
    const styleOf = (element: Element, name: string): string => element.computedStyleMap().get(name)?.toString() ?? '';
    const ownText = (element: Element): string => (
      [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? '').join('').replace(/\s+/g, ' ').trim()
    );
    const attributesOf = (element: Element): string => (
      [...element.attributes].filter(({ name, value }) => !['id', 'class', 'data-newest'].includes(name) && !(name === 'style' && value === ''))
        .map(({ name, value }) => (value === '' ? name : `${name}=${withoutTimes(value)}`)).sort().join(' ')
    );
    const stylesOf = (element: Element): string => {
      // The parts of a drawing have their shape in their attributes, and their colours from the group they are in.
      if (element instanceof SVGGeometryElement) return '';
      const around = element.parentElement ?? plain;
      const taken = inherited.filter((name) => styleOf(element, name) !== styleOf(around, name));
      const set = own.filter((name) => styleOf(element, name) !== (name === 'display' ? 'block' : styleOf(plain, name)));
      const border = set.includes('border-top-style') ? ['border-top-color'] : [];
      return [...taken, ...set, ...border].map((name) => `${name}: ${styleOf(element, name)}`).join('; ');
    };
    const beforeOf = (element: Element): string => {
      const style = getComputedStyle(element, '::before');
      const isThere = style.content !== 'none' && style.content !== 'normal';
      return isThere ? ` ::before {${before.map((name) => `${name}: ${style.getPropertyValue(name)}`).join('; ')}}` : '';
    };
    const lineOf = (element: Element): string => {
      const name = [element.tagName.toLowerCase(), ...(element.id ? [`#${element.id}`] : []), ...[...element.classList].map((className) => `.${className}`)].join('');
      // It fills with the time that is left.
      if (element.id === 'progress-bar') return name;
      const attributes = attributesOf(element);
      const text = withoutTimes(ownText(element));
      const styles = stylesOf(element);
      return `${name}${attributes && ` [${attributes}]`}${text && ` ${JSON.stringify(text)}`}${styles && ` {${styles}}`}${beforeOf(element)}`;
    };
    const linesOf = (element: Element, depth: number): string[] => [
      `${'  '.repeat(depth)}${lineOf(element)}`,
      ...[...element.children].flatMap((child) => linesOf(child, depth + 1)),
    ];

    for (const animation of document.getAnimations()) animation.finish();
    const html = document.documentElement;
    // What an element is with no stylesheet. The name of the font is then the computer's own.
    const plain = document.createElement('div');
    plain.style.setProperty('all', 'initial');
    html.append(plain);
    const lines = [`title: ${document.title}`, lineOf(html), ...linesOf(document.body, 0)];
    plain.remove();
    return lines;
  }, { inherited: INHERITED, own: OWN, before: BEFORE });
}
