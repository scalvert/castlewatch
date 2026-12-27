// The formatter, fed events directly. Styles show as tags.
import { describe, expect, test } from 'vitest';
import { commitSubject, formatDuration, formatTokens } from '../src/format.ts';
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

  test('a commit with git options before the subcommand still shows its subject', () => {
    expect(commitSubject("git -c commit.gpgsign=false commit -m 'Make the check pass'")).toBe(
      'Make the check pass'
    );
  });

  test('a Codex command shows without the shell around it', () => {
    expect(
      formatEvents([{ kind: 'toolCall', name: 'Bash', args: "/bin/zsh -lc 'sh check.sh'" }])
    ).toEqual(['<yellow>Bash</> <dim>sh check.sh</>']);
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

describe('tool results', () => {
  const call = { kind: 'toolCall', name: 'Bash', args: 'sh check.sh' } as const;
  const failed = {
    kind: 'toolResult',
    name: 'Bash',
    target: 'sh check.sh',
    isOk: false,
    exitCode: 1,
    output: 'ok.txt is missing\nsecond line',
  } as const;

  test('a successful call adds nothing', () => {
    expect(
      formatEvents([call, { kind: 'toolResult', name: 'Bash', target: 'sh check.sh', isOk: true }])
    ).toEqual(['<yellow>Bash</> <dim>sh check.sh</>']);
  });

  test('a failure right after its call gives the exit code and its output', () => {
    expect(formatEvents([call, failed])).toEqual([
      '<yellow>Bash</> <dim>sh check.sh</>',
      '  <red>✘ exit 1</> <dim>ok.txt is missing</>',
      '    <dim>second line</>',
    ]);
  });

  test('a failure after other output names the call it belongs to', () => {
    const out = formatEvents([call, { kind: 'text', text: 'Waiting.' }, failed]);
    expect(out.slice(-4)).toEqual([
      '',
      '  <red>✘ exit 1</> <yellow>Bash</> <dim>sh check.sh</>',
      '    <dim>ok.txt is missing</>',
      '    <dim>second line</>',
    ]);
  });

  test('a refused call says so', () => {
    const refused = { ...failed, exitCode: undefined, isRefused: true, output: 'Needs approval' };
    expect(formatEvents([call, refused])[1]).toBe('  <red>✘ refused</> <dim>Needs approval</>');
  });
});

describe('session totals', () => {
  test('a session prints its calls, failures, time, tokens and cost on one line', () => {
    expect(
      formatEvents([
        {
          kind: 'session',
          calls: 11,
          failed: 5,
          durationMs: 21_080,
          inputTokens: 619_925,
          outputTokens: 3411,
          costUsd: 0.0258,
        },
      ])
    ).toEqual([
      '<dim>· 11 tool calls, </><red>5 failed</><dim> · 21s · 620k tokens in, 3.4k out · $0.03</>',
    ]);
  });

  test('a session with no failures and no cost leaves both out', () => {
    expect(formatEvents([{ kind: 'session', calls: 1, failed: 0 }])).toEqual([
      '<dim>· 1 tool call</><dim></>',
    ]);
  });

  test('durations and token counts read the way a person would say them', () => {
    expect([850, 21_080, 192_000, 180_000].map((ms) => formatDuration(ms))).toEqual([
      '850ms',
      '21s',
      '3m 12s',
      '3m',
    ]);
    expect([950, 3411, 619_925, 1_250_000].map((count) => formatTokens(count))).toEqual([
      '950',
      '3.4k',
      '620k',
      '1.3M',
    ]);
  });
});
