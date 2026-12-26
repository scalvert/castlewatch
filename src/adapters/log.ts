import type { AgentEvent, WatchEvent } from '../model.ts';

/**
 * Turns a Sandcastle run log, one line at a time, into events.
 *
 * Sandcastle writes its own steps as whole lines, so those parse exactly. The
 * agent's output is harder. A tool call is written as `Name(args)` in one write,
 * so a heredoc or a commit message keeps all its lines, and nothing marks where
 * the call ends; the parser counts parentheses and ends the call on the line
 * that balances them. The agent's text arrives as chunks with no line break
 * between them, so one message's last sentence can run into the next one's
 * first; the parser splits those where a sentence ends and a capital follows.
 * Both are guesses, which is why the events file is the better input.
 */
export interface LogParser {
  /**
   * Parses one line, without its line break.
   * @returns The events it completes, perhaps none while a tool call is open.
   */
  line(line: string): WatchEvent[];
  /**
   * Ends the input.
   * @returns What is still held, such as a tool call the input ended inside.
   */
  end(): WatchEvent[];
}

const RUN_STARTED = /^--- Run started: (.+) ---$/;
const ITERATION = /^Iteration (\d+)\/(\d+)$/;

/**
 * Sandcastle's own steps, as its file display writes them.
 */
const PHASES = [
  /^Sandcastle Run$/,
  /^Setting up sandbox( done \(.+\))?$/,
  /^Expanding shell expressions( done \(.+\))?$/,
  /^Syncing (in|out)( done \(.+\))?$/,
  /^Capturing session( done \(.+\))?$/,
  /^Collecting commits( done \(.+\))?$/,
  /^Agent (started|stopped)$/,
  /^Agent idle for \d+ minutes?$/,
  /^Agent signaled completion/,
  /^Completion signal seen but agent process is hanging/,
  /^Run complete:/,
  /^Context window:/,
];

const TOOL_CALL = /^([A-Z][A-Za-z\d]*|mcp__[\w-]+)\((.*)$/;

/**
 * A tool call longer than this is cut off, so a call whose parentheses never
 * balance, such as one with a lone `(` inside a string, cannot swallow the log.
 */
const MAX_CALL_LINES = 500;

/**
 * Where a message ends and the next begins with no break between them: a
 * sentence's end right after a lowercase letter, digit, `)` or backtick, then a
 * capital and a lowercase letter. File names (`README.md`) and versions
 * (`v1.2.3`) do not match.
 */
const RUN_ON_SENTENCE = /(?<=[a-z\d)`][.!?:])(?=[A-Z][a-z])/;

/**
 * Whether a line is one that Sandcastle wrote itself, which a tool call can
 * never contain because Sandcastle writes each on a line of its own.
 * @param line A line of the log.
 * @returns True for the run delimiter, an iteration or a phase.
 */
function isStructural(line: string): boolean {
  return RUN_STARTED.test(line) || ITERATION.test(line) || PHASES.some((p) => p.test(line));
}

/**
 * Counts the open parentheses of a tool call across its lines.
 *
 * A shell command's parentheses inside quotes or a heredoc's body are text, not
 * syntax, and a lone one there, as in `grep 'f(x'`, would otherwise hold the
 * call open until the end of the agent's turn. So for `Bash` the counter skips
 * quoted text, comments and heredoc bodies. Other tools' arguments are not
 * shell, where an apostrophe is just an apostrophe, so it counts every
 * parenthesis there.
 */
class ParenthesisCounter {
  #isShell: boolean;
  #quote: "'" | '"' | undefined;
  #heredoc: string | undefined;
  #depth = 1;

  /**
   * @param isShell Whether the arguments are a shell command.
   */
  constructor(isShell: boolean) {
    this.#isShell = isShell;
  }

  /**
   * Whether the call's arguments are complete after the lines counted so far.
   * @returns True once every parenthesis, quote and heredoc is closed.
   */
  get isBalanced(): boolean {
    return this.#depth <= 0 && this.#quote === undefined && this.#heredoc === undefined;
  }

  /**
   * Counts one line.
   * @param line One line of the call's arguments.
   */
  count(line: string): void {
    if (!this.#isShell) {
      for (const character of line) {
        if (character === '(') this.#depth++;
        else if (character === ')') this.#depth--;
      }
      return;
    }
    if (this.#heredoc !== undefined) {
      // The delimiter ends the body even when Sandcastle's closing `)` follows
      // it on the same line, as in `EOF)`.
      const body = line.replace(/^\t+/, '');
      const after = body.slice(this.#heredoc.length);
      if (!body.startsWith(this.#heredoc) || !/^[\s")]*$/.test(after)) return;
      this.#heredoc = undefined;
      line = after;
    }
    for (let index = 0; index < line.length; index++) {
      const character = line[index];
      if (this.#quote === "'") {
        if (character === "'") this.#quote = undefined;
      } else if (this.#quote === '"') {
        if (character === '\\') index++;
        else if (character === '"') this.#quote = undefined;
      } else if (character === '\\') {
        index++;
      } else if (character === "'" || character === '"') {
        this.#quote = character;
      } else if (character === '#' && (index === 0 || /\s/.test(line[index - 1] ?? ''))) {
        break;
      } else if (character === '(') {
        this.#depth++;
      } else if (character === ')') {
        this.#depth--;
      }
    }
    // A heredoc starts on the next line even when its `<<` sits inside a
    // quoted `$(cat <<'EOF'`, as in a commit message.
    const heredoc = /<<-?\s*(['"]?)(\w+)\1/.exec(line.replaceAll('<<<', ''));
    if (heredoc) this.#heredoc = heredoc[2];
  }
}

/**
 * Splits a line of the agent's text where two messages ran together.
 * @param line A line of text from the log.
 * @returns One text event per sentence run that starts a message.
 */
export function splitRunOnText(line: string): AgentEvent[] {
  return line.split(RUN_ON_SENTENCE).map((text) => ({ kind: 'text', text }));
}

/**
 * Creates a parser for one log. Keep one per file, since a tool call can span
 * the lines of several reads.
 * @returns A parser to push lines through.
 */
export function createLogParser(): LogParser {
  let call: { name: string; lines: string[]; counter: ParenthesisCounter } | undefined;
  // Indented lines are Sandcastle's details only right after its own lines;
  // after the agent's text, an indented line is part of that text.
  let isAfterStructure = false;

  const closeCall = (): WatchEvent[] => {
    if (!call) return [];
    const { name, lines } = call;
    call = undefined;
    return [{ kind: 'toolCall', name, args: lines.join('\n') }];
  };

  const extendCall = (line: string): WatchEvent[] => {
    if (!call) return [];
    call.lines.push(line);
    call.counter.count(line);
    if (call.counter.isBalanced) {
      call.lines[call.lines.length - 1] = line.replace(/\)\s*$/, '');
      return closeCall();
    }
    return call.lines.length >= MAX_CALL_LINES ? closeCall() : [];
  };

  const parse = (raw: string): WatchEvent[] => {
    const line = raw.replace(/\r$/, '');
    if (call) {
      if (!isStructural(line)) return extendCall(line);
      return [...closeCall(), ...parse(line)];
    }

    let match = RUN_STARTED.exec(line);
    if (match) {
      isAfterStructure = true;
      const label = match[1] ?? '';
      const startedAt = new Date(label);
      return [
        {
          kind: 'run',
          label,
          startedAt: Number.isNaN(startedAt.getTime()) ? undefined : startedAt,
        },
      ];
    }
    match = ITERATION.exec(line);
    if (match) {
      isAfterStructure = true;
      return [{ kind: 'iteration', number: Number(match[1]), total: Number(match[2]) }];
    }
    if (PHASES.some((pattern) => pattern.test(line))) {
      isAfterStructure = true;
      return [{ kind: 'phase', text: line }];
    }
    if (isAfterStructure && /^ {2}\S/.test(line)) return [{ kind: 'detail', text: line.trim() }];
    isAfterStructure = false;

    if (line.trim() === '') return [{ kind: 'text', text: '' }];

    match = TOOL_CALL.exec(line);
    if (match) {
      const name = match[1] ?? 'Tool';
      call = { name, lines: [], counter: new ParenthesisCounter(name === 'Bash') };
      return extendCall(match[2] ?? '');
    }
    return splitRunOnText(line);
  };

  return { line: parse, end: closeCall };
}
