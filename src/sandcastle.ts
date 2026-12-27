import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createRawReader } from './adapters/agents.ts';
import { eventsPathFor } from './source.ts';

/**
 * Sandcastle's `AgentStreamEvent`, written out here so that importing this
 * module does not load Sandcastle. A test checks that the two stay compatible.
 */
export type AgentStreamEvent =
  | {
      readonly type: 'text';
      readonly message: string;
      readonly iteration: number;
      readonly timestamp: Date;
    }
  | {
      readonly type: 'toolCall';
      readonly name: string;
      readonly formattedArgs: string;
      readonly iteration: number;
      readonly timestamp: Date;
    }
  | {
      readonly type: 'raw';
      readonly line: string;
      readonly iteration: number;
      readonly timestamp: Date;
    };

/**
 * The file form of Sandcastle's `LoggingOption`, which `withEvents` returns.
 */
export interface FileLoggingOption {
  readonly type: 'file';
  readonly path: string;
  readonly onAgentStreamEvent: (event: AgentStreamEvent) => void;
  readonly verbose?: boolean;
}

/**
 * Options for {@link withEvents}.
 */
export interface WithEventsOptions {
  /**
   * Your own handler, called for every event before castlewatch records it.
   */
  onAgentStreamEvent?: (event: AgentStreamEvent) => void;
  /**
   * Passed through to Sandcastle: also write the agent's raw output to the log.
   */
  verbose?: boolean;
}

/**
 * Returns Sandcastle logging options that write the run log to `logPath`, as
 * Sandcastle does by default, and also record the agent's text and tool calls
 * in an events file beside it, which castlewatch reads for exact output.
 *
 * The events file is the log's path with `.log` replaced by `.events.jsonl`,
 * one JSON object per line. This function creates it at once, before the run
 * starts, so castlewatch knows to wait for its events from the run's first
 * line.
 *
 * Raw events are the agent command's own JSON output. They are not written as
 * they come, because they repeat the session's whole context, host paths
 * included, and every byte a command printed. For Claude Code and Codex, the
 * file gets only how each tool call ended, with the start of a failed call's
 * output, and each session's totals.
 * @example
 * await run({ ..., logging: withEvents('.sandcastle/logs/issue-42.log') });
 * @param logPath Where Sandcastle writes the run log.
 * @param options Your own event handler, and Sandcastle's `verbose` setting.
 * @returns The value for `run`'s `logging` option.
 */
export function withEvents(logPath: string, options: WithEventsOptions = {}): FileLoggingOption {
  const eventsPath = eventsPathFor(logPath);
  const reader = createRawReader();
  mkdirSync(path.dirname(eventsPath), { recursive: true });
  appendFileSync(eventsPath, '');
  return {
    type: 'file',
    path: logPath,
    ...(options.verbose !== undefined && { verbose: options.verbose }),
    onAgentStreamEvent: (event) => {
      options.onAgentStreamEvent?.(event);
      if (event.type !== 'raw') {
        appendFileSync(eventsPath, `${JSON.stringify(event)}\n`);
        return;
      }
      const { iteration, timestamp } = event;
      const records = reader.line(event.line, timestamp);
      const lines = records.map(
        (record) => `${JSON.stringify({ ...record, iteration, timestamp })}\n`
      );
      if (lines.length > 0) appendFileSync(eventsPath, lines.join(''));
    },
  };
}
