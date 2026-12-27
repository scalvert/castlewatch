// The withEvents helper, called the way Sandcastle calls the handler it returns.
import { afterEach, beforeEach, expect, test } from 'vitest';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentStreamEvent as SandcastleEvent, LoggingOption } from '@ai-hero/sandcastle';
import { withEvents, type AgentStreamEvent } from '../src/sandcastle.ts';
import { createLogSource } from '../src/source.ts';

// This test's temporary directory.
const current = { directory: '' };

beforeEach(() => {
  current.directory = mkdtempSync(path.join(tmpdir(), 'castlewatch-'));
});

afterEach(() => {
  rmSync(current.directory, { recursive: true, force: true });
});

const at = new Date('2026-12-26T19:00:01.000Z');

test("what withEvents returns is a value for Sandcastle's logging option", () => {
  // These assignments are the test: they fail the typecheck if Sandcastle's
  // types and castlewatch's drift apart.
  const logging: LoggingOption = withEvents(path.join(current.directory, 'run.log'));
  const event: AgentStreamEvent = {} as SandcastleEvent;
  expect(logging.type).toBe('file');
  expect(event).toBeDefined();
});

test('the events file exists before the run starts, beside the log', () => {
  const log = path.join(current.directory, 'logs', 'issue-7.log');
  const logging = withEvents(log);
  expect(logging.path).toBe(log);
  expect(existsSync(path.join(current.directory, 'logs', 'issue-7.events.jsonl'))).toBe(true);
});

test('text and tool calls are recorded, raw output is not, and your handler sees all three', () => {
  const log = path.join(current.directory, 'issue-7.log');
  const seen: string[] = [];
  const logging = withEvents(log, {
    onAgentStreamEvent: (event) => {
      seen.push(event.type);
    },
  });
  logging.onAgentStreamEvent({ type: 'text', message: 'Hi.\n', iteration: 1, timestamp: at });
  logging.onAgentStreamEvent({ type: 'raw', line: '{}', iteration: 1, timestamp: at });
  logging.onAgentStreamEvent({
    type: 'toolCall',
    name: 'Bash',
    formattedArgs: 'ls',
    iteration: 1,
    timestamp: at,
  });
  expect(seen).toEqual(['text', 'raw', 'toolCall']);
  const lines = readFileSync(path.join(current.directory, 'issue-7.events.jsonl'), 'utf8')
    .trim()
    .split('\n');
  expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
    { type: 'text', message: 'Hi.\n', iteration: 1, timestamp: at.toISOString() },
    {
      type: 'toolCall',
      name: 'Bash',
      formattedArgs: 'ls',
      iteration: 1,
      timestamp: at.toISOString(),
    },
  ]);
});

test('castlewatch reads back what withEvents recorded', () => {
  const log = path.join(current.directory, 'issue-7.log');
  const logging = withEvents(log);
  logging.onAgentStreamEvent({
    type: 'toolCall',
    name: 'Bash',
    formattedArgs: 'ls',
    iteration: 1,
    timestamp: at,
  });
  appendFileSync(
    log,
    [
      '--- Run started: 2026-12-26T19:00:00.000Z ---',
      'Iteration 1/1',
      'Agent started',
      'Bash(ls',
      'Agent stopped',
      '',
    ].join('\n')
  );
  const source = createLogSource(log);
  const events = [...source.read(), ...source.end()];
  expect(events.filter((event) => event.kind === 'toolCall')).toEqual([
    { kind: 'toolCall', name: 'Bash', args: 'ls', at },
  ]);
});

test("an agent's raw output is recorded as tool results and session totals, never as it came", () => {
  const log = path.join(current.directory, 'issue-7.log');
  const logging = withEvents(log);
  const raw = (line: object, ms: number): void => {
    logging.onAgentStreamEvent({
      type: 'raw',
      line: JSON.stringify(line),
      iteration: 1,
      timestamp: new Date(at.getTime() + ms),
    });
  };
  raw({ type: 'system', subtype: 'init', cwd: '/work/repo', tools: ['Bash'] }, 0);
  raw(
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/work/repo/a.ts' } },
        ],
      },
    },
    100
  );
  raw(
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Updated a.ts' }] },
    },
    350
  );
  raw(
    {
      type: 'result',
      duration_ms: 900,
      total_cost_usd: 0.5,
      usage: { input_tokens: 10, output_tokens: 2 },
    },
    900
  );
  const text = readFileSync(path.join(current.directory, 'issue-7.events.jsonl'), 'utf8');
  expect(text).not.toContain('/work/repo');
  expect(text).not.toContain('Updated a.ts');
  expect(
    text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string })
  ).toEqual([
    expect.objectContaining({ type: 'toolCall', name: 'Edit', formattedArgs: 'a.ts' }),
    expect.objectContaining({
      type: 'toolResult',
      name: 'Edit',
      target: 'a.ts',
      isOk: true,
      durationMs: 250,
    }),
    expect.objectContaining({
      type: 'session',
      calls: 1,
      failed: 0,
      durationMs: 900,
      costUsd: 0.5,
    }),
  ]);
});
