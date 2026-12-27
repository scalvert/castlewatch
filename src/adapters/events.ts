import type { AgentEvent } from '../model.ts';
import type { RawRecord } from './agents.ts';

/**
 * Where an event belongs in the run, and when Sandcastle sent it.
 */
interface Stamp {
  iteration: number;
  timestamp: Date;
}

/**
 * One line of an events file, with its timestamp as an ISO string: Sandcastle's
 * `AgentStreamEvent` as JSON, or a record that `withEvents` read from a raw one.
 */
export type StreamEvent =
  | ({ type: 'text'; message: string } & Stamp)
  | ({ type: 'toolCall'; name: string; formattedArgs: string } & Stamp)
  | ({ type: 'raw'; line: string } & Stamp)
  | (RawRecord & Stamp);

/**
 * Reads an optional field of a given type.
 * @param record The record.
 * @param key The field.
 * @param type Its `typeof`.
 * @returns An object with the field when it has that type, or an empty one.
 */
function optional(
  record: Record<string, unknown>,
  key: string,
  type: 'number' | 'string' | 'boolean'
): Record<string, unknown> {
  return typeof record[key] === type ? { [key]: record[key] } : {};
}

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
  if (
    record.type === 'toolResult' &&
    typeof record.name === 'string' &&
    typeof record.target === 'string' &&
    typeof record.isOk === 'boolean'
  ) {
    return {
      type: 'toolResult',
      name: record.name,
      target: record.target,
      isOk: record.isOk,
      ...optional(record, 'exitCode', 'number'),
      ...optional(record, 'isRefused', 'boolean'),
      ...optional(record, 'output', 'string'),
      ...optional(record, 'durationMs', 'number'),
      iteration,
      timestamp,
    };
  }
  if (
    record.type === 'session' &&
    typeof record.calls === 'number' &&
    typeof record.failed === 'number'
  ) {
    return {
      type: 'session',
      calls: record.calls,
      failed: record.failed,
      ...optional(record, 'durationMs', 'number'),
      ...optional(record, 'inputTokens', 'number'),
      ...optional(record, 'outputTokens', 'number'),
      ...optional(record, 'costUsd', 'number'),
      iteration,
      timestamp,
    };
  }
  return undefined;
}

/**
 * Turns stream events into the agent's lines of text, its tool calls, their
 * results and its session totals.
 *
 * Sandcastle sends the agent's text in chunks that end at a sentence or a line
 * break, so a line can arrive in several chunks and is held until it ends. When
 * one message ends and the next starts with no line break between them, the
 * chunk boundary says where, so the next message starts a new line. Raw events
 * are dropped: `withEvents` records what castlewatch needs from them as tool
 * results and session totals instead.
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
    if (event.type === 'toolResult') {
      const { name, target, isOk, exitCode, isRefused, output, durationMs, timestamp } = event;
      return [
        ...flush(),
        {
          kind: 'toolResult',
          name,
          target,
          isOk,
          exitCode,
          isRefused,
          output,
          durationMs,
          at: timestamp,
        },
      ];
    }
    if (event.type === 'session') {
      const { calls, failed, durationMs, inputTokens, outputTokens, costUsd, timestamp } = event;
      return [
        ...flush(),
        {
          kind: 'session',
          calls,
          failed,
          durationMs,
          inputTokens,
          outputTokens,
          costUsd,
          at: timestamp,
        },
      ];
    }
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
