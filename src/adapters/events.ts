import type { AgentEvent } from '../model.ts';

/**
 * One line of an events file: Sandcastle's `AgentStreamEvent` as JSON, with its
 * timestamp as an ISO string.
 */
export type StreamEvent =
  | { type: 'text'; message: string; iteration: number; timestamp: Date }
  | { type: 'toolCall'; name: string; formattedArgs: string; iteration: number; timestamp: Date }
  | { type: 'raw'; line: string; iteration: number; timestamp: Date };

/**
 * Reads one line of an events file.
 * @param line A line that may hold one event as JSON.
 * @returns The event, or undefined when the line is not one.
 */
export function parseStreamEvent(line: string): StreamEvent | undefined {
  if (!line.startsWith('{')) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const timestamp = new Date(typeof record.timestamp === 'string' ? record.timestamp : NaN);
  const iteration = record.iteration;
  if (typeof iteration !== 'number' || Number.isNaN(timestamp.getTime())) return undefined;
  if (record.type === 'text' && typeof record.message === 'string') {
    return { type: 'text', message: record.message, iteration, timestamp };
  }
  if (
    record.type === 'toolCall' &&
    typeof record.name === 'string' &&
    typeof record.formattedArgs === 'string'
  ) {
    const { name, formattedArgs } = record;
    return { type: 'toolCall', name, formattedArgs, iteration, timestamp };
  }
  if (record.type === 'raw' && typeof record.line === 'string') {
    return { type: 'raw', line: record.line, iteration, timestamp };
  }
  return undefined;
}

/**
 * Turns stream events into the agent's lines of text and tool calls.
 *
 * Sandcastle sends the agent's text in chunks that end at a sentence or a line
 * break, so a line can arrive in several chunks and is held until it ends. When
 * one message ends and the next starts with no line break between them, the
 * chunk boundary says where, so the next message starts a new line. Raw events
 * are the agent command's own output, which the log leaves out too, so they
 * are dropped.
 */
export interface StreamAssembler {
  /**
   * Adds one event.
   * @returns The events it completes.
   */
  add(event: StreamEvent): AgentEvent[];
  /**
   * Ends a stretch of output, such as when the agent stops.
   * @returns The line still held, if any.
   */
  flush(): AgentEvent[];
}

/**
 * Creates an assembler. Keep one per input, since a line of text can span
 * several events.
 * @returns The assembler.
 */
export function createStreamAssembler(): StreamAssembler {
  let partial = '';
  let partialAt: Date | undefined;

  const flush = (): AgentEvent[] => {
    if (partial === '') return [];
    const out: AgentEvent[] = [{ kind: 'text', text: partial, at: partialAt }];
    partial = '';
    partialAt = undefined;
    return out;
  };

  const add = (event: StreamEvent): AgentEvent[] => {
    if (event.type === 'raw') return [];
    if (event.type === 'toolCall') {
      return [
        ...flush(),
        { kind: 'toolCall', name: event.name, args: event.formattedArgs, at: event.timestamp },
      ];
    }
    let message = event.message;
    if (/[.!?:]$/.test(partial) && /^[A-Z]/.test(message)) message = `\n${message}`;
    const out: AgentEvent[] = [];
    let start = 0;
    for (let index = message.indexOf('\n'); index !== -1; index = message.indexOf('\n', start)) {
      out.push({
        kind: 'text',
        text: partial + message.slice(start, index),
        at: partialAt ?? event.timestamp,
      });
      partial = '';
      partialAt = undefined;
      start = index + 1;
    }
    const rest = message.slice(start);
    if (rest !== '') {
      partialAt ??= event.timestamp;
      partial += rest;
    }
    return out;
  };

  return { add, flush };
}
