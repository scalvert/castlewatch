import { unwrapShell } from './adapters/agents.ts';
import type { SessionEvent, ToolCallEvent, ToolResultEvent, WatchEvent } from './model.ts';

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
 * A duration as a person would say it: `850ms`, `21s` or `3m 12s`.
 * @param ms The duration in milliseconds.
 * @returns The duration.
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
}

/**
 * A token count, shortened: `950`, `3.4k` or `1.2M`.
 * @param count The count.
 * @returns The count.
 */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/**
 * A session's totals as one line: calls, failures, time, tokens and cost, each
 * when the agent reported it.
 * @param event The session.
 * @returns The parts of the line, with the failure count apart so it can be
 *   styled on its own.
 */
export function sessionParts(event: SessionEvent): { calls: string; failed: string; rest: string } {
  const calls = `${event.calls} tool call${event.calls === 1 ? '' : 's'}`;
  const failed = event.failed > 0 ? `${event.failed} failed` : '';
  const rest: string[] = [];
  if (event.durationMs !== undefined) rest.push(formatDuration(event.durationMs));
  if (event.inputTokens !== undefined || event.outputTokens !== undefined) {
    const input = event.inputTokens === undefined ? '?' : formatTokens(event.inputTokens);
    const output = event.outputTokens === undefined ? '?' : formatTokens(event.outputTokens);
    rest.push(`${input} tokens in, ${output} out`);
  }
  if (event.costUsd !== undefined) {
    rest.push(event.costUsd < 0.01 ? 'under $0.01' : `$${event.costUsd.toFixed(2)}`);
  }
  return { calls, failed, rest: rest.map((part) => ` · ${part}`).join('') };
}

/**
 * The subject of a `git commit -m` in a tool call, from a quoted message or the
 * first line of a heredoc.
 * @param commandArguments The tool call's arguments.
 * @returns The subject, or undefined when the call makes no commit.
 */
export function commitSubject(commandArguments: string): string | undefined {
  // `git -c <name>=<value> commit` is still a commit.
  const git = String.raw`git(?:\s+-c\s+\S+)*\s+commit\b`;
  const heredoc = new RegExp(
    String.raw`${git}[^\n]*?-m\s+"\$\(cat <<-?\s*'?(\w+)'?\s*\n([^\n]*)`
  ).exec(commandArguments);
  if (heredoc) return heredoc[2]?.trim() || undefined;
  const quoted = new RegExp(String.raw`${git}[^\n]*?-m\s+(["'])([^\n]+?)(?:\1|\n|$)`).exec(
    commandArguments
  );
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
  // The call printed last, so that a failed result right after it need not
  // repeat the command.
  let lastCall: { name: string; target: string } | undefined;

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
    // Sandcastle passes Codex's commands on as Codex reports them, wrapped in
    // the shell that runs them.
    const shown = event.name === 'Bash' ? unwrapShell(event.args) : event.args;
    const lines = shown.split('\n');
    const extra = lines.length - 1;
    const more = extra > 0 ? ` (+${extra} line${extra === 1 ? '' : 's'})` : '';
    const room = width() - gutterWidth - event.name.length - 1 - more.length;
    let summary = `${style('yellow', event.name)} ${style('dim', fit(lines[0]?.trim() ?? '', room))}`;
    if (more) summary += style('dim', more);
    const subject = commitSubject(shown);
    const out = [summary];
    if (subject) out.push(`  ${style('green', 'commit')} ${subject}`);
    const printed = block('call', out, event.at);
    lastCall = { name: event.name, target: lines[0]?.trim() ?? '' };
    return printed;
  };

  const toolResult = (event: ToolResultEvent): string[] => {
    const call = lastCall;
    lastCall = undefined;
    if (event.isOk) return [];
    let label = 'failed';
    if (event.isRefused) label = 'refused';
    else if (event.exitCode !== undefined) label = `exit ${event.exitCode}`;
    const isAfterCall = call?.name === event.name && call.target === event.target.trim();
    const room = width() - gutterWidth - 4;
    const output = (event.output ?? '').split('\n').filter((line) => line !== '');
    let first = `  ${style('red', `✘ ${label}`)}`;
    if (isAfterCall) {
      const head = output.shift();
      if (head) first += ` ${style('dim', fit(head, room - label.length - 1))}`;
    } else {
      const targetRoom = room - label.length - event.name.length - 2;
      first += ` ${style('yellow', event.name)} ${style('dim', fit(event.target, targetRoom))}`;
    }
    const lines = [first, ...output.map((line) => `    ${style('dim', fit(line, room))}`)];
    return block('call', lines, event.at);
  };

  const session = (event: SessionEvent): string[] => {
    const { calls, failed, rest } = sessionParts(event);
    const counts = failed
      ? `${style('dim', `· ${calls}, `)}${style('red', failed)}`
      : style('dim', `· ${calls}`);
    return block('phase', [counts + style('dim', rest)], event.at);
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
    if (event.kind === 'toolResult') return toolResult(event);
    if (event.kind !== 'toolCall') lastCall = undefined;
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
      case 'session': {
        return session(event);
      }
    }
  };

  return { format };
}
