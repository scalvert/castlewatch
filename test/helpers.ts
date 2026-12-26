// Shared helpers: a style that shows as tags, and runs of the parsers and the
// formatter over whole inputs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLogParser } from '../src/adapters/log.ts';
import { createFormatter, type FormatterOptions, type StyleFormat } from '../src/format.ts';
import type { WatchEvent } from '../src/model.ts';

/**
 * A style that wraps text in tags, so a test can see what is styled how.
 * @param format The style names.
 * @param text The text.
 * @returns The text in tags, such as `<bold+cyan>text</>`.
 */
export const tagStyle = (format: StyleFormat, text: string): string =>
  `<${[format].flat().join('+')}>${text}</>`;

/**
 * The path of a fixture.
 * @param name The fixture's file name.
 * @returns Its absolute path.
 */
export function fixturePath(name: string): string {
  return fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
}

/**
 * The lines of a fixture.
 * @param name The fixture's file name.
 * @returns Its lines.
 */
export function fixtureLines(name: string): string[] {
  return readFileSync(fixturePath(name), 'utf8').split('\n');
}

/**
 * Parses log lines in one go.
 * @param lines The log, one string per line.
 * @returns The events.
 */
export function parseLog(lines: readonly string[]): WatchEvent[] {
  const parser = createLogParser();
  return [...lines.flatMap((line) => parser.line(line)), ...parser.end()];
}

/**
 * Formats events in one go, with tags for styles and 80 columns.
 * @param events The events.
 * @param options Formatter options to change.
 * @returns The printed lines.
 */
export function formatEvents(
  events: readonly WatchEvent[],
  options: Partial<FormatterOptions> = {}
): string[] {
  const formatter = createFormatter({ style: tagStyle, width: 80, ...options });
  return events.flatMap((event) => formatter.format(event));
}

/**
 * Parses log lines and formats them.
 * @param lines The log, one string per line.
 * @param options Formatter options to change.
 * @returns The printed lines.
 */
export function formatLog(
  lines: readonly string[],
  options: Partial<FormatterOptions> = {}
): string[] {
  return formatEvents(parseLog(lines), options);
}
