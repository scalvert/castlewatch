/**
 * Renders castlewatch's output for a run log as an SVG terminal window, for the
 * README. It runs the same source and formatter as the command, so the picture
 * changes when the output does: rerun it after changing the formatter.
 *
 *   node --experimental-strip-types scripts/render-example.ts \
 *     test/fixtures/issue-50.log docs/example.svg 2-31,97-102,126-133
 *
 * The third argument picks line ranges of the output; a dim `⋮` marks each gap.
 */
import { writeFileSync } from 'node:fs';
import { styleText } from 'node:util';
import { createFormatter, type StyleFormat } from '../src/format.ts';
import { createLogSource } from '../src/source.ts';

const [logPath, outPath, ranges = ''] = process.argv.slice(2);
if (!logPath || !outPath) {
  throw new Error('usage: render-example.ts <run log> <output svg> [ranges such as 2-31,97-102]');
}

const WIDTH = 92;
const FONT_SIZE = 13;
const LINE_HEIGHT = 19;
// Monospace glyphs are about 0.6em wide; the window is sized with a little room to spare.
const CHAR_WIDTH = FONT_SIZE * 0.62;
const PADDING = 16;
const TITLE_BAR = 32;

const FOREGROUND = '#c9d1d9';
const BACKGROUND = '#0d1117';

interface Pen {
  bold: boolean;
  dim: boolean;
  color: string | undefined;
}

interface Run extends Pen {
  text: string;
}

const style = (format: StyleFormat, text: string): string =>
  styleText(format as Parameters<typeof styleText>[0], text, { validateStream: false });

const COLORS = new Map<number, string>([
  [31, '#ff7b72'],
  [32, '#3fb950'],
  [33, '#d29922'],
  [34, '#58a6ff'],
  [35, '#d2a8ff'],
  [36, '#56d4dd'],
]);

const formatter = createFormatter({ style, width: WIDTH });
const lines = createLogSource(logPath)
  .end()
  .flatMap((event) => formatter.format(event));

const rows = pick(lines, ranges).flatMap((line) => wrap(parse(line), WIDTH));
writeFileSync(outPath, svg(rows));
console.log(`Wrote ${outPath}: ${rows.length} rows from ${lines.length} lines of output.`);

/**
 * Picks line ranges, counted from 1, and marks each gap between them.
 * @param all Every line of output.
 * @param spec Ranges such as `2-31,97-102`, or empty for every line.
 * @returns The lines to draw.
 */
function pick(all: string[], spec: string): string[] {
  if (!spec) return all;
  const picked: string[] = [];
  for (const [index, part] of spec.split(',').entries()) {
    const [from = 1, to = all.length] = part.split('-').map(Number);
    if (index > 0) picked.push(style('dim', '⋮'));
    picked.push(...all.slice(from - 1, to));
  }
  return picked;
}

/**
 * Splits a line with ANSI styles into runs of equally styled text.
 * @param line The line.
 * @returns Its runs.
 */
function parse(line: string): Run[] {
  const runs: Run[] = [];
  const pen: Pen = { bold: false, dim: false, color: undefined };
  // eslint-disable-next-line no-control-regex -- ANSI escapes start with ESC.
  for (const part of line.split(/(\u{1B}\[[\d;]*m)/u)) {
    // eslint-disable-next-line no-control-regex -- ANSI escapes start with ESC.
    const codes = /^\u{1B}\[([\d;]*)m$/u.exec(part);
    if (!codes) {
      if (part) runs.push({ ...pen, text: part });
      continue;
    }
    const sgr = (codes[1] || '0').split(';');
    for (const code of sgr) apply(pen, Number(code));
  }
  return runs;
}

/**
 * Applies one SGR code, of the few that `styleText` writes, to the pen.
 * @param pen The current style.
 * @param code The code.
 */
function apply(pen: Pen, code: number): void {
  switch (code) {
    case 0: {
      Object.assign(pen, { bold: false, dim: false, color: undefined });
      break;
    }
    case 1: {
      pen.bold = true;
      break;
    }
    case 2: {
      pen.dim = true;
      break;
    }
    case 22: {
      Object.assign(pen, { bold: false, dim: false });
      break;
    }
    case 39: {
      pen.color = undefined;
      break;
    }
    default: {
      pen.color = COLORS.get(code) ?? pen.color;
    }
  }
}

/**
 * Wraps runs at the terminal's width, as a terminal does.
 * @param runs One line's runs.
 * @param width The columns.
 * @returns The rows, each a list of runs.
 */
function wrap(runs: Run[], width: number): Run[][] {
  const rows: Run[][] = [[]];
  let column = 0;
  for (const run of runs) {
    let rest = run.text;
    while (rest) {
      if (column === width) {
        rows.push([]);
        column = 0;
      }
      const piece = [...rest].slice(0, width - column).join('');
      rows.at(-1)?.push({ ...run, text: piece });
      column += [...piece].length;
      rest = rest.slice(piece.length);
    }
  }
  return rows;
}

/**
 * Escapes text for XML. Spaces become no-break spaces, because SVG viewers
 * collapse leading spaces even with `white-space: pre`, and indentation carries
 * meaning here.
 * @param text The text.
 * @returns The escaped text.
 */
function escape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll(' ', '\u{A0}');
}

/**
 * Draws the rows in a terminal window.
 * @param rows The rows.
 * @returns The SVG document.
 */
function svg(rows: Run[][]): string {
  const width = Math.ceil(WIDTH * CHAR_WIDTH + PADDING * 2);
  const height = TITLE_BAR + PADDING * 2 + rows.length * LINE_HEIGHT;
  const text = rows
    .map((row, index) => {
      const y = TITLE_BAR + PADDING + (index + 1) * LINE_HEIGHT - 5;
      const spans = row
        .map((run) => {
          const attributes = [
            run.color ? `fill="${run.color}"` : '',
            run.bold ? 'font-weight="bold"' : '',
            run.dim ? 'opacity="0.55"' : '',
          ].filter(Boolean);
          const body = escape(run.text);
          return attributes.length > 0 ? `<tspan ${attributes.join(' ')}>${body}</tspan>` : body;
        })
        .join('');
      return `  <text x="${PADDING}" y="${y}">${spans}</text>`;
    })
    .join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" rx="8" fill="${BACKGROUND}"/>
  <circle cx="20" cy="16" r="6" fill="#ff5f57"/>
  <circle cx="40" cy="16" r="6" fill="#febc2e"/>
  <circle cx="60" cy="16" r="6" fill="#28c840"/>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="${FONT_SIZE}" fill="${FOREGROUND}">
${text}
  </g>
</svg>
`;
}
