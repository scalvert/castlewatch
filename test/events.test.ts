// The events adapter: lines of an events file, and Sandcastle's text chunks
// put back together into lines.
import { describe, expect, test } from 'vitest';
import {
  createStreamAssembler,
  parseStreamEvent,
  type StreamEvent,
} from '../src/adapters/events.ts';

const at = new Date('2026-12-26T19:09:10.000Z');

/**
 * A text event.
 * @param message The chunk.
 * @returns The event.
 */
const text = (message: string): StreamEvent => ({
  type: 'text',
  message,
  iteration: 1,
  timestamp: at,
});

/**
 * Assembles events in one go.
 * @param events The events.
 * @returns What the assembler yields, flushed at the end.
 */
function assemble(events: StreamEvent[]): unknown[] {
  const assembler = createStreamAssembler();
  return [...events.flatMap((event) => assembler.add(event)), ...assembler.flush()];
}

describe('reading an events file', () => {
  test('a line of JSON that Sandcastle sent reads as its event', () => {
    const line = JSON.stringify({
      type: 'toolCall',
      name: 'Bash',
      formattedArgs: 'ls',
      iteration: 2,
      timestamp: at,
    });
    expect(parseStreamEvent(line)).toEqual({
      type: 'toolCall',
      name: 'Bash',
      formattedArgs: 'ls',
      iteration: 2,
      timestamp: at,
    });
  });

  test('a tool result and session totals that withEvents recorded read back', () => {
    const timestamp = '2026-12-27T18:00:00.000Z';
    expect(
      parseStreamEvent(
        JSON.stringify({
          type: 'toolResult',
          name: 'Bash',
          target: 'sh check.sh',
          isOk: false,
          exitCode: 1,
          iteration: 1,
          timestamp,
        })
      )
    ).toEqual({
      type: 'toolResult',
      name: 'Bash',
      target: 'sh check.sh',
      isOk: false,
      exitCode: 1,
      iteration: 1,
      timestamp: new Date(timestamp),
    });
    expect(
      parseStreamEvent(
        JSON.stringify({ type: 'session', calls: 2, failed: 0, iteration: 1, timestamp })
      )
    ).toEqual({
      type: 'session',
      calls: 2,
      failed: 0,
      iteration: 1,
      timestamp: new Date(timestamp),
    });
  });

  test('a line that is not an event reads as nothing', () => {
    expect(parseStreamEvent('Agent started')).toBeUndefined();
    expect(parseStreamEvent('{"type":"text"}')).toBeUndefined();
    expect(parseStreamEvent('{not json')).toBeUndefined();
  });
});

describe('putting text back together', () => {
  test('chunks of one line join into one line', () => {
    expect(assemble([text('Reading the '), text('tests now'), text('.\n')])).toEqual([
      { kind: 'text', text: 'Reading the tests now.', at },
    ]);
  });

  test('a message that starts right after another ends starts a new line', () => {
    expect(assemble([text('Tests pass.'), text('Now committing.')])).toEqual([
      { kind: 'text', text: 'Tests pass.', at },
      { kind: 'text', text: 'Now committing.', at },
    ]);
  });

  test('a file name split across chunks is not taken for a sentence end', () => {
    expect(assemble([text('Read README.'), text('md first.')])).toEqual([
      { kind: 'text', text: 'Read README.md first.', at },
    ]);
  });

  test('a tool call ends the line before it, and raw output is dropped', () => {
    expect(
      assemble([
        text('Checking'),
        { type: 'raw', line: '{"type":"assistant"}', iteration: 1, timestamp: at },
        { type: 'toolCall', name: 'Bash', formattedArgs: 'npm test', iteration: 1, timestamp: at },
      ])
    ).toEqual([
      { kind: 'text', text: 'Checking', at },
      { kind: 'toolCall', name: 'Bash', args: 'npm test', at },
    ]);
  });
});
