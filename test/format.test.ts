// The formatter, fed events directly. Styles show as tags.
import { describe, expect, test } from 'vitest';
import { commitSubject } from '../src/format.ts';
import { formatEvents, formatLog } from './helpers.ts';

describe('tool calls', () => {
  test('a long command is cut to the width', () => {
    const [line] = formatEvents([{ kind: 'toolCall', name: 'Bash', args: 'x'.repeat(200) }]);
    expect(line).toContain('…');
    expect((line ?? '').replaceAll(/<[^>]*>/g, '')).toHaveLength(80);
  });

  test('a commit shows its quoted subject under the tool call', () => {
    const out = formatLog([
      'Bash(git add -A && git commit -q -m "feat: add the watcher',
      '',
      'Body.")',
    ]);
    expect(out[1]).toBe('  <green>commit</> feat: add the watcher');
  });

  test('a commit whose message is a heredoc shows the heredoc first line as its subject', () => {
    const arguments_ =
      'git commit -m "$(cat <<\'EOF\'\nfix: stop at the delimiter\n\nBody.\nEOF\n)"';
    expect(commitSubject(arguments_)).toBe('fix: stop at the delimiter');
  });

  test('a call that makes no commit shows no subject', () => {
    expect(commitSubject('git log -m')).toBeUndefined();
  });
});

describe("the agent's text", () => {
  test('Markdown bold, code and bullets are styled', () => {
    expect(formatEvents([{ kind: 'text', text: '- **Checks:** `npm test` passes' }])).toEqual([
      '  • <bold>Checks:</> <cyan>npm test</> passes',
    ]);
  });

  test('a Markdown heading is bold', () => {
    expect(formatEvents([{ kind: 'text', text: '## Summary' }])).toEqual(['<bold>Summary</>']);
  });

  test('the completion signal and the review verdicts stand out', () => {
    expect(formatLog(['<promise>COMPLETE</promise>'])).toEqual(['<green+bold>✔ Complete</>']);
    expect(formatLog(['<verdict>APPROVE</verdict>'])).toEqual(['<green+bold>✔ Approved</>']);
    expect(formatLog(['<verdict>CHANGES</verdict>'])).toEqual(['<red+bold>✘ Changes requested</>']);
  });

  test('runs of blank lines print as one', () => {
    expect(formatLog(['One.', '', '', '', 'Two.'])).toEqual(['One.', '', 'Two.']);
  });
});

describe("Sandcastle's steps", () => {
  test('phases are dim, and an iteration is a header', () => {
    expect(formatLog(['Iteration 2/3', 'Agent started', 'Setting up sandbox done (1.5s)'])).toEqual(
      [
        '<bold+cyan>▸ Iteration 2 of 3</>',
        '<dim>· Agent started</>',
        '<dim>· Setting up sandbox done (1.5s)</>',
      ]
    );
  });

  test('an idle agent and a run that ends without completing are warnings', () => {
    expect(
      formatLog([
        'Agent idle for 5 minutes',
        'Run complete: reached 3 iteration(s) without completion signal.',
      ])
    ).toEqual([
      '<yellow>· Agent idle for 5 minutes</>',
      '<yellow>· Run complete: reached 3 iteration(s) without completion signal.</>',
    ]);
  });

  test('a run header starts a new section', () => {
    const at = new Date('2026-12-26T18:05:21.000Z');
    expect(formatEvents([{ kind: 'run', startedAt: at, label: '' }])).toEqual([
      '',
      `<bold+magenta>━━ Run started ${at.toLocaleString()} ━━</>`,
    ]);
  });
});

describe('the time gutter', () => {
  const at = new Date(2026, 11, 26, 10, 43, 35);

  test('the first line of each new block shows the time and the rest line up', () => {
    const out = formatLog(['Checking the tests.', 'Still checking.', 'Bash(ls)'], {
      gutter: true,
      clock: () => at,
    });
    expect(out).toEqual([
      '<dim>10:43:35</> Checking the tests.',
      '         Still checking.',
      '',
      '<dim>10:43:35</> <yellow>Bash</> <dim>ls</>',
    ]);
  });

  test("an event's own time wins over the clock", () => {
    const own = new Date(2026, 11, 26, 9, 0, 1);
    const out = formatEvents([{ kind: 'text', text: 'Hello.', at: own }], {
      gutter: true,
      clock: () => at,
    });
    expect(out).toEqual(['<dim>09:00:01</> Hello.']);
  });

  test('without a time the gutter is blank, so the history lines up with live lines', () => {
    const out = formatLog(['Sandcastle Run', '  Agent: review-pr-74'], {
      gutter: true,
    });
    expect(out).toEqual([
      '         <dim>· Sandcastle Run</>',
      '         <dim>  Agent: review-pr-74</>',
    ]);
  });

  test('a tool call with a gutter still fits the width', () => {
    const [line] = formatEvents([{ kind: 'toolCall', name: 'Bash', args: 'y'.repeat(200) }], {
      gutter: true,
      clock: () => at,
    });
    expect((line ?? '').replaceAll(/<[^>]*>/g, '')).toHaveLength(80);
  });
});
