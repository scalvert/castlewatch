import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { createStreamAssembler, parseStreamEvent, type StreamEvent } from './adapters/events.ts';
import { createLogParser } from './adapters/log.ts';
import { createMerger, type MergerOptions } from './merge.ts';
import type { WatchEvent } from './model.ts';

/**
 * Something that produces events from input as it arrives.
 */
export interface Source {
  /**
   * Reads what is new.
   * @returns The events it completes.
   */
  read(): WatchEvent[];
  /**
   * Ends the input.
   * @returns What is still held.
   */
  end(): WatchEvent[];
}

/**
 * The events file that `withEvents` writes beside a run log: the log's path with
 * `.log` replaced by `.events.jsonl`.
 * @param logPath The run log's path.
 * @returns The events file's path.
 */
export function eventsPathFor(logPath: string): string {
  return `${logPath.replace(/\.log$/, '')}.events.jsonl`;
}

/**
 * Reads a file as it grows, a whole line at a time. A file that shrinks was
 * replaced or truncated, so it is read again from the start.
 */
export class FileTail {
  #offset = 0;
  #rest = '';
  #decoder = new StringDecoder('utf8');
  #buffer = Buffer.alloc(64 * 1024);
  readonly path: string;

  /**
   * @param path The file to read.
   */
  constructor(path: string) {
    this.path = path;
  }

  /**
   * Reads what was added since the last call.
   * @returns The complete lines added, without their line breaks.
   */
  read(): string[] {
    let size: number;
    try {
      size = statSync(this.path).size;
    } catch {
      return [];
    }
    if (size < this.#offset) {
      this.#offset = 0;
      this.#rest = '';
    }
    if (size === this.#offset) return [];
    const descriptor = openSync(this.path, 'r');
    try {
      while (this.#offset < size) {
        const length = Math.min(this.#buffer.length, size - this.#offset);
        const read = readSync(descriptor, this.#buffer, 0, length, this.#offset);
        if (read === 0) break;
        this.#offset += read;
        this.#rest += this.#decoder.write(this.#buffer.subarray(0, read));
      }
    } finally {
      closeSync(descriptor);
    }
    const lines = this.#rest.split('\n');
    this.#rest = lines.pop() ?? '';
    return lines;
  }

  /**
   * Takes the last line when the file does not end with a line break.
   * @returns That line, or nothing.
   */
  end(): string[] {
    const rest = this.#rest;
    this.#rest = '';
    return rest === '' ? [] : [rest];
  }
}

/**
 * Parses lines that may be a run log, an events file, or a mix, such as a
 * file passed on the command line or what arrives on standard input. Each line
 * that holds a stream event as JSON is read as one; every other line goes to the
 * log parser.
 */
export interface LineParser {
  /**
   * Parses lines.
   * @returns The events they complete.
   */
  lines(lines: readonly string[]): WatchEvent[];
  /**
   * Ends the input.
   * @returns What is still held.
   */
  end(): WatchEvent[];
}

/**
 * Creates a parser for lines of either kind.
 * @returns The parser.
 */
export function createLineParser(): LineParser {
  const log = createLogParser();
  const assembler = createStreamAssembler();
  return {
    lines: (lines) =>
      lines.flatMap((line) => {
        const event = parseStreamEvent(line);
        if (event) return assembler.add(event);
        return [...assembler.flush(), ...log.line(line)];
      }),
    end: () => [...assembler.flush(), ...log.end()],
  };
}

/**
 * Follows a run log and, when there is one, the events file beside it. The
 * events file may appear after the log, so each read looks for it until it does.
 * @param logPath The run log.
 * @param options The merger's clock and how long it waits for events.
 * @returns The source.
 */
export function createLogSource(logPath: string, options: MergerOptions = {}): Source {
  const log = new FileTail(logPath);
  const parser = createLogParser();
  const merger = createMerger(options);
  const eventsPath = eventsPathFor(logPath);
  let events: FileTail | undefined;

  const readEvents = (): WatchEvent[] => {
    if (!events && existsSync(eventsPath)) {
      events = new FileTail(eventsPath);
      merger.expectEvents();
    }
    if (!events) return [];
    const parsed = events
      .read()
      .map((line) => parseStreamEvent(line))
      .filter((event): event is StreamEvent => event !== undefined);
    return merger.addStreamEvents(parsed);
  };

  const readLog = (lines: string[]): WatchEvent[] => {
    // The merger matches an event to its run by time, so it needs every run's
    // start before it reads an earlier run's lines.
    for (const line of lines) {
      const match = /^--- Run started: (.+) ---$/.exec(line);
      const at = new Date(match?.[1] ?? NaN);
      if (!Number.isNaN(at.getTime())) merger.noteRunStart(at);
    }
    return merger.addLogEvents(lines.flatMap((line) => parser.line(line)));
  };

  return {
    // The events file goes first because Sandcastle sends an event at about the
    // time it writes the line, and the merger can only use events it has.
    read: () => [...readEvents(), ...readLog(log.read()), ...merger.tick()],
    end: () => [
      ...readEvents(),
      ...readLog([...log.read(), ...log.end()]),
      ...merger.addLogEvents(parser.end()),
      ...merger.end(),
    ],
  };
}
