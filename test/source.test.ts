// A run log followed with and without the events file beside it, through the
// files themselves, as the CLI reads them.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { appendFileSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WatchEvent } from '../src/model.ts';
import { createLogSource, eventsPathFor, FileTail } from '../src/source.ts';
import { fixturePath } from './helpers.ts';

// This test's temporary current.directory, and the run log in it.
const current = { directory: '', log: '' };

beforeEach(() => {
  current.directory = mkdtempSync(path.join(tmpdir(), 'castlewatch-'));
  current.log = path.join(current.directory, 'issue-7.log');
});

afterEach(() => {
  rmSync(current.directory, { recursive: true, force: true });
});

const RUN_START = '2026-12-26T19:00:00.000Z';
const RUN = [`--- Run started: ${RUN_START} ---`, 'Iteration 1/1', 'Agent started'];

/**
 * One line of an events file.
 * @param event The event, without its iteration and time.
 * @param seconds Seconds after the run started.
 * @param iteration The iteration.
 * @returns The line.
 */
function eventLine(event: Record<string, string>, seconds: number, iteration = 1): string {
  const timestamp = new Date(Date.parse(RUN_START) + seconds * 1000).toISOString();
  return JSON.stringify({ ...event, iteration, timestamp });
}

/**
 * The agent's output among events, without times.
 * @param events The events.
 * @returns Each text and tool call as one string.
 */
function agentOutput(events: WatchEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.kind === 'text') return [event.text];
    if (event.kind === 'toolCall') return [`${event.name}(${event.args})`];
    return [];
  });
}

describe('a log with no events file', () => {
  test("the log's inferred tool calls and text are what shows", () => {
    writeFileSync(current.log, [...RUN, 'Bash(ls)', 'Done.', 'Agent stopped', ''].join('\n'));
    const source = createLogSource(current.log);
    const events = [...source.read(), ...source.end()];
    expect(agentOutput(events)).toEqual(['Bash(ls)', 'Done.']);
    expect(events.at(-1)).toEqual({ kind: 'phase', text: 'Agent stopped' });
  });
});

describe('a log with an events file', () => {
  test("the events replace the log's guesses, inside the log's structure", () => {
    // The log alone cannot tell where this call ends: its parenthesis is
    // inside a Python string in a heredoc it never closes.
    writeFileSync(
      current.log,
      [...RUN, 'Bash(python3 -c "print(\'(\')"', 'Done.', 'Agent stopped', ''].join('\n')
    );
    writeFileSync(
      eventsPathFor(current.log),
      [
        eventLine(
          { type: 'toolCall', name: 'Bash', formattedArgs: 'python3 -c "print(\'(\')"' },
          1
        ),
        eventLine({ type: 'text', message: 'Done.' }, 2),
        '',
      ].join('\n')
    );
    const source = createLogSource(current.log);
    const events = [...source.read(), ...source.end()];
    expect(events.map((event) => event.kind)).toEqual([
      'run',
      'iteration',
      'phase',
      'toolCall',
      'text',
      'phase',
    ]);
    expect(agentOutput(events)).toEqual(['Bash(python3 -c "print(\'(\')")', 'Done.']);
  });

  test('events that arrive after the log lines still replace them', () => {
    writeFileSync(eventsPathFor(current.log), '');
    writeFileSync(current.log, [...RUN, 'Bash(ls)', ''].join('\n'));
    let now = 0;
    const source = createLogSource(current.log, { now: () => now, waitMs: 3000 });
    expect(agentOutput(source.read())).toEqual([]);
    appendFileSync(
      eventsPathFor(current.log),
      `${eventLine({ type: 'toolCall', name: 'Bash', formattedArgs: 'ls' }, 1)}\n`
    );
    now = 500;
    expect(agentOutput(source.read())).toEqual(['Bash(ls)']);
    appendFileSync(current.log, 'Agent stopped\n');
    expect(source.read()).toEqual([{ kind: 'phase', text: 'Agent stopped' }]);
  });

  test("a run that sends no events shows the log's output once the wait is over", () => {
    writeFileSync(eventsPathFor(current.log), '');
    writeFileSync(current.log, [...RUN, 'Bash(ls)', ''].join('\n'));
    let now = 0;
    const source = createLogSource(current.log, { now: () => now, waitMs: 3000 });
    expect(agentOutput(source.read())).toEqual([]);
    now = 3000;
    expect(agentOutput(source.read())).toEqual(['Bash(ls)']);
    appendFileSync(current.log, 'Next.\n');
    expect(agentOutput(source.read())).toEqual(['Next.']);
  });

  test("each iteration's stretch takes only that iteration's events", () => {
    writeFileSync(
      current.log,
      [
        ...RUN.slice(0, 1),
        'Iteration 1/2',
        'Agent started',
        'Agent stopped',
        'Iteration 2/2',
        'Agent started',
        'Agent stopped',
        '',
      ].join('\n')
    );
    writeFileSync(
      eventsPathFor(current.log),
      [
        eventLine({ type: 'text', message: 'First.\n' }, 1, 1),
        eventLine({ type: 'text', message: 'Second.\n' }, 9, 2),
        '',
      ].join('\n')
    );
    const source = createLogSource(current.log);
    const events = [...source.read(), ...source.end()];
    const kinds = events.map((event) =>
      event.kind === 'text' || event.kind === 'phase' ? event.text : event.kind
    );
    expect(kinds).toEqual([
      'run',
      'iteration',
      'Agent started',
      'First.',
      'Agent stopped',
      'iteration',
      'Agent started',
      'Second.',
      'Agent stopped',
    ]);
  });

  test('in a real current.log, a run from before the events file keeps its own output', () => {
    // review-pr-74.log holds two runs. Only the second sent events here.
    copyFileSync(fixturePath('review-pr-74.log'), current.log);
    const secondRun = Date.parse('2026-12-26T19:08:59.773Z');
    const event = (seconds: number, body: Record<string, string>): string =>
      JSON.stringify({ ...body, iteration: 1, timestamp: new Date(secondRun + seconds * 1000) });
    writeFileSync(
      eventsPathFor(current.log),
      [
        event(1, { type: 'toolCall', name: 'Bash', formattedArgs: 'git log --oneline' }),
        event(2, { type: 'text', message: 'Looks right.\n' }),
        event(3, { type: 'text', message: '<verdict>APPROVE</verdict>\n' }),
        '',
      ].join('\n')
    );
    const source = createLogSource(current.log);
    const output = agentOutput([...source.read(), ...source.end()]);
    expect(output).toContain('<verdict>CHANGES</verdict>');
    expect(output.slice(-3)).toEqual([
      'Bash(git log --oneline)',
      'Looks right.',
      '<verdict>APPROVE</verdict>',
    ]);
    expect(output).not.toContain("I found nothing that should stop the merge, so I'm approving.");
  });
});

describe('reading a growing file', () => {
  test('a line is held until its line break arrives, and a truncated file starts over', () => {
    const file = path.join(current.directory, 'grow.log');
    writeFileSync(file, 'one\ntw');
    const tail = new FileTail(file);
    expect(tail.read()).toEqual(['one']);
    appendFileSync(file, 'o\n');
    expect(tail.read()).toEqual(['two']);
    writeFileSync(file, 'new\n');
    expect(tail.read()).toEqual(['new']);
  });
});
