import type { ToolCallEvent, WatchEvent } from './model.ts';

/**
 * A style name that `node:util` `styleText` accepts, or several of them.
 */
export type StyleFormat = string | readonly string[];

/**
 * Applies a style to text. The CLI passes `styleText`, which leaves text plain
 * under `NO_COLOR` or when output goes to a pipe; tests pass one that writes
 * tags, so they can see what is styled how.
 */
export type Style = (format: StyleFormat, text: string) => string;

/**
 * Options for {@link createFormatter}.
 */
export interface FormatterOptions {
  style: Style;
  /**
   * Columns available, or a function that reads them as the terminal resizes.
   * Tool calls are cut to fit; text wraps as the terminal wraps it.
   */
  width: number | (() => number);
  /**
   * Whether to show a time gutter. Its first line in each new block shows the
   * event's time, or the clock's when the event has none.
   */
  gutter?: boolean;
  /**
   * The time for events that carry none, or undefined to leave the gutter blank.
   */
  clock?: () => Date | undefined;
}

/**
 * Turns events into the lines to print.
 */
export interface Formatter {
  /**
   * Formats one event.
   * @returns The lines to print, perhaps none.
   */
  format(event: WatchEvent): string[];
}

/**
 * The gutter's width: `HH:MM:SS` and a space.
 */
const GUTTER = 9;

type Block = 'none' | 'blank' | 'text' | 'call' | 'phase';

/**
 * Cuts text to fit, marking the cut with an ellipsis.
 * @param text The text.
 * @param room The columns available.
 * @returns The text, at most `room` columns wide.
 */
function fit(text: string, room: number): string {
  return text.length > room ? `${text.slice(0, Math.max(room - 1, 1))}…` : text;
}

/**
 * The subject of a `git commit -m` in a tool call, from a quoted message or the
 * first line of a heredoc.
 * @param commandArguments The tool call's arguments.
 * @returns The subject, or undefined when the call makes no commit.
 */
export function commitSubject(commandArguments: string): string | undefined {
  const heredoc = /git commit\b[^\n]*?-m\s+"\$\(cat <<-?\s*'?(\w+)'?\s*\n([^\n]*)/.exec(
    commandArguments
  );
  if (heredoc) return heredoc[2]?.trim() || undefined;
  const quoted = /git commit\b[^\n]*?-m\s+(["'])([^\n]+?)(?:\1|\n|$)/.exec(commandArguments);
  return quoted?.[2]?.trim() || undefined;
}

/**
 * Creates a formatter. It keeps what kind of block printed last, so it puts one
 * blank line between blocks of different kinds and shows the time only where a
 * new block starts.
 * @param options How to style, how wide to print, and whether to show times.
 * @returns The formatter.
 */
export function createFormatter(options: FormatterOptions): Formatter {
  const { style } = options;
  const width = (): number => (typeof options.width === 'number' ? options.width : options.width());
  const gutterWidth = options.gutter ? GUTTER : 0;
  let last: Block = 'none';

  const gutter = (isFirst: boolean, at: Date | undefined): string => {
    if (!options.gutter) return '';
    const time = isFirst ? (at ?? options.clock?.()) : undefined;
    if (!time) return ' '.repeat(GUTTER);
    return `${style('dim', time.toTimeString().slice(0, 8))} `;
  };

  /**
   * Prints lines as a block of one kind, set apart from a block of another.
   * @param kind The kind of block.
   * @param lines Its lines.
   * @param at The time to show in the gutter, if the event has one.
   * @returns The lines to print.
   */
  const block = (kind: Block, lines: string[], at?: Date): string[] => {
    const isApart = kind !== last && kind !== 'phase' && last !== 'none' && last !== 'blank';
    const out = isApart ? [''] : [];
    for (const [index, line] of lines.entries()) {
      out.push(gutter(index === 0 && kind !== last, at) + line);
    }
    last = kind;
    return out;
  };

  const inline = (text: string): string =>
    text
      .replaceAll(/\*\*([^*]+)\*\*/g, (_, bold: string) => style('bold', bold))
      .replaceAll(/`([^`]+)`/g, (_, code: string) => style('cyan', code));

  const toolCall = (event: ToolCallEvent): string[] => {
    const lines = event.args.split('\n');
    const extra = lines.length - 1;
    const more = extra > 0 ? ` (+${extra} line${extra === 1 ? '' : 's'})` : '';
    const room = width() - gutterWidth - event.name.length - 1 - more.length;
    let summary = `${style('yellow', event.name)} ${style('dim', fit(lines[0]?.trim() ?? '', room))}`;
    if (more) summary += style('dim', more);
    const subject = commitSubject(event.args);
    const out = [summary];
    if (subject) out.push(`  ${style('green', 'commit')} ${subject}`);
    return block('call', out, event.at);
  };

  const text = (line: string, at: Date | undefined): string[] => {
    const trimmed = line.trim();
    if (trimmed === '') {
      if (last === 'blank' || last === 'none') return [];
      last = 'blank';
      return [''];
    }
    let match = /^<promise>(\w+)<\/promise>$/.exec(trimmed);
    if (match) {
      const word = match[1] === 'COMPLETE' ? 'Complete' : (match[1] ?? '');
      return block('phase', [style(['green', 'bold'], `✔ ${word}`)], at);
    }
    match = /^<verdict>(\w+)<\/verdict>$/.exec(trimmed);
    if (match) {
      const marker =
        match[1] === 'APPROVE'
          ? style(['green', 'bold'], '✔ Approved')
          : style(['red', 'bold'], '✘ Changes requested');
      return block('phase', [marker], at);
    }
    match = /^#{1,6} (.+)$/.exec(trimmed);
    if (match) return block('text', [style('bold', match[1] ?? '')], at);
    match = /^(\s*)[-*] (.*)$/.exec(line);
    if (match) return block('text', [`${match[1]}  • ${inline(match[2] ?? '')}`], at);
    return block('text', [inline(line)], at);
  };

  const format = (event: WatchEvent): string[] => {
    switch (event.kind) {
      case 'run': {
        const when = event.startedAt ? event.startedAt.toLocaleString() : event.label;
        last = 'none';
        return ['', style(['bold', 'magenta'], `━━ Run started ${when} ━━`)];
      }
      case 'iteration': {
        const header = `▸ Iteration ${event.number} of ${event.total}`;
        return block('phase', [style(['bold', 'cyan'], header)]);
      }
      case 'phase': {
        const isWarn = /^Agent idle|without completion signal|is hanging/.test(event.text);
        return block('phase', [style(isWarn ? 'yellow' : 'dim', `· ${event.text}`)]);
      }
      case 'detail': {
        return block('phase', [style('dim', `  ${event.text}`)]);
      }
      case 'toolCall': {
        return toolCall(event);
      }
      case 'text': {
        return text(event.text, event.at);
      }
    }
  };

  return { format };
}
