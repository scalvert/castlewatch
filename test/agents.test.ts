// The raw reader, fed the output that Claude Code and Codex wrote for one small
// task. The fixtures were recorded with each agent's real CLI and stripped of
// host paths and fields the reader does not use.
import { describe, expect, test } from 'vitest';
import {
  createRawReader,
  unwrapShell,
  type RawRecord,
  type SessionRecord,
  type ToolResultRecord,
} from '../src/adapters/agents.ts';
import { fixtureLines } from './helpers.ts';

/**
 * Reads a recorded stream as Sandcastle would send it, one line every 100ms.
 * @param name The fixture.
 * @returns The records.
 */
function read(name: string): RawRecord[] {
  const reader = createRawReader();
  const start = Date.parse('2026-12-27T18:00:00.000Z');
  return fixtureLines(name)
    .filter((line) => line !== '')
    .flatMap((line, index) => reader.line(line, new Date(start + index * 100)));
}

const results = (records: RawRecord[]): ToolResultRecord[] =>
  records.filter((record): record is ToolResultRecord => record.type === 'toolResult');

const sessions = (records: RawRecord[]): SessionRecord[] =>
  records.filter((record): record is SessionRecord => record.type === 'session');

describe('Claude Code', () => {
  const records = read('claude-stream.jsonl');

  test('every tool call gets a result, and the failures say why', () => {
    const all = results(records);
    expect(all).toHaveLength(11);
    expect(all.filter((result) => !result.isOk)).toHaveLength(5);
    expect(all.find((result) => result.exitCode !== undefined)).toMatchObject({
      name: 'Bash',
      target: 'sh check.sh',
      isOk: false,
      exitCode: 1,
      output: 'ok.txt is missing or does not say ready',
    });
    expect(all.filter((result) => result.isRefused)).toHaveLength(4);
  });

  test('a successful call keeps no output', () => {
    const ok = results(records).filter((result) => result.isOk);
    expect(ok.length).toBeGreaterThan(0);
    expect(ok.every((result) => result.output === undefined)).toBe(true);
  });

  test('calls that Sandcastle leaves out are reported, with paths from the working directory', () => {
    expect(records.filter((record) => record.type === 'toolCall')).toEqual([
      { type: 'toolCall', name: 'Read', formattedArgs: 'notes.txt' },
      { type: 'toolCall', name: 'Write', formattedArgs: 'ok.txt' },
    ]);
  });

  test("the session's totals come from its result line", () => {
    expect(sessions(records)).toEqual([
      {
        type: 'session',
        calls: 11,
        failed: 5,
        durationMs: 21_080,
        inputTokens: 619_925,
        outputTokens: 3411,
        costUsd: 0.025845886000000005,
      },
    ]);
  });
});

describe('Codex', () => {
  const records = read('codex-stream.jsonl');

  test('every command gets a result with its exit code, without the shell around it', () => {
    const all = results(records);
    expect(all).toHaveLength(13);
    expect(all[0]).toMatchObject({ name: 'Bash', target: 'ls', isOk: true, exitCode: 0 });
    expect(all.filter((result) => !result.isOk).map((result) => result.exitCode)).toEqual([1, 255]);
  });

  test("a failed command keeps the start of its output, and durations come from Sandcastle's times", () => {
    const failed = results(records).find((result) => result.exitCode === 1);
    expect(failed).toMatchObject({
      target: 'sh check.sh',
      output: 'ok.txt is missing or does not say ready',
      durationMs: 100,
    });
  });

  test('Codex reports no calls of its own, since Sandcastle reports every command', () => {
    expect(records.filter((record) => record.type === 'toolCall')).toEqual([]);
  });

  test("the session's totals come from the completed turn, with no cost", () => {
    const [session] = sessions(records);
    expect(session).toMatchObject({ calls: 13, failed: 2, outputTokens: 531 });
    expect(session?.costUsd).toBeUndefined();
    expect(session?.durationMs).toBeGreaterThan(0);
  });
});

describe('reading any line', () => {
  test('a line that is not JSON, or JSON of no known shape, reads as nothing', () => {
    const reader = createRawReader();
    const at = new Date();
    expect(reader.line('plain text', at)).toEqual([]);
    expect(reader.line('{"type":"rate_limit_event"}', at)).toEqual([]);
    expect(reader.line('{not json', at)).toEqual([]);
  });

  test("a failed call keeps at most three lines of its output, so the file can't fill with it", () => {
    const reader = createRawReader();
    const at = new Date();
    reader.line(
      JSON.stringify({
        type: 'item.started',
        item: { id: 'a', type: 'command_execution', command: 'npm test' },
      }),
      at
    );
    const [record] = reader.line(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'a',
          type: 'command_execution',
          command: 'npm test',
          status: 'failed',
          exit_code: 1,
          aggregated_output: 'one\ntwo\n\nthree\nfour\n',
        },
      }),
      at
    );
    expect(record).toMatchObject({ output: 'one\ntwo\nthree' });
  });

  test("a subagent's calls are not counted as the main agent's", () => {
    const reader = createRawReader();
    const line = JSON.stringify({
      type: 'assistant',
      parent_tool_use_id: 'toolu_parent',
      message: { content: [{ type: 'tool_use', id: 'toolu_child', name: 'Read', input: {} }] },
    });
    expect(reader.line(line, new Date())).toEqual([]);
  });
});

describe('unwrapping Codex commands', () => {
  test.each([
    ["/bin/zsh -lc 'sh check.sh'", 'sh check.sh'],
    [String.raw`/bin/bash -lc 'echo '\''hi'\'''`, "echo 'hi'"],
    [
      String.raw`/bin/zsh -lc "printf 'ready\\n' > ok.txt && echo \"done\""`,
      String.raw`printf 'ready\n' > ok.txt && echo "done"`,
    ],
    ['/opt/homebrew/bin/zsh -lc ls', 'ls'],
    ['git status', 'git status'],
  ])('%s', (command, expected) => {
    expect(unwrapShell(command)).toBe(expected);
  });
});
