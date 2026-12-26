// The plain log adapter, fed lines the way Sandcastle writes them, and two real
// run logs from a repository that uses Sandcastle.
import { describe, expect, test } from 'vitest';
import { fixtureLines, formatLog, parseLog } from './helpers.ts';

describe('tool calls', () => {
  test('a tool call that spans lines prints as one line with the count of the rest', () => {
    expect(
      formatLog(["Bash(cat > notes.txt <<'EOF'", 'first', 'second', 'EOF)', 'Done writing.'])
    ).toEqual([
      "<yellow>Bash</> <dim>cat > notes.txt <<'EOF'</><dim> (+3 lines)</>",
      '',
      'Done writing.',
    ]);
  });

  test('parentheses inside a tool call do not end it early', () => {
    const events = parseLog(['Bash(node -e "f(1)', 'g(2)', '(3)")', 'After.']);
    expect(events).toEqual([
      { kind: 'toolCall', name: 'Bash', args: 'node -e "f(1)\ng(2)\n(3)"' },
      { kind: 'text', text: 'After.' },
    ]);
  });

  test('a line Sandcastle writes itself ends a tool call whose parentheses never balance', () => {
    const events = parseLog(['Bash(echo "(unclosed"', 'Agent stopped']);
    expect(events).toEqual([
      { kind: 'toolCall', name: 'Bash', args: 'echo "(unclosed"' },
      { kind: 'phase', text: 'Agent stopped' },
    ]);
  });

  test('a log that ends inside a tool call still yields the call', () => {
    expect(parseLog(['Bash(echo "(unclosed"'])).toEqual([
      { kind: 'toolCall', name: 'Bash', args: 'echo "(unclosed"' },
    ]);
  });

  test('a tool call from an MCP server is recognized by its name', () => {
    expect(parseLog(['mcp__github__get_issue({"number":7})'])).toEqual([
      { kind: 'toolCall', name: 'mcp__github__get_issue', args: '{"number":7}' },
    ]);
  });
});

describe("the agent's text", () => {
  test('messages that ran together are split into sentences', () => {
    expect(formatLog(['Tests pass.Now committing the change.'])).toEqual([
      'Tests pass.',
      'Now committing the change.',
    ]);
  });

  test('a version or a file name is not split as a sentence', () => {
    expect(formatLog(['Read README.md and v1.2.3 first.'])).toEqual([
      'Read README.md and v1.2.3 first.',
    ]);
  });

  test('an indented line after text stays text, not a Sandcastle detail', () => {
    expect(parseLog(['Agent started', 'Steps:', '  - one'])).toEqual([
      { kind: 'phase', text: 'Agent started' },
      { kind: 'text', text: 'Steps:' },
      { kind: 'text', text: '  - one' },
    ]);
  });
});

describe("Sandcastle's own lines", () => {
  test('the run, its summary, iterations and phases parse exactly', () => {
    expect(
      parseLog([
        '--- Run started: 2026-12-26T19:08:59.773Z ---',
        'Sandcastle Run',
        '  Agent: review-pr-74',
        'Iteration 1/1',
        'Expanding shell expressions',
        '  cat .sandcastle/craft.md → ~559 tokens',
        'Expanding shell expressions done (0.1s)',
      ])
    ).toEqual([
      {
        kind: 'run',
        label: '2026-12-26T19:08:59.773Z',
        startedAt: new Date('2026-12-26T19:08:59.773Z'),
      },
      { kind: 'phase', text: 'Sandcastle Run' },
      { kind: 'detail', text: 'Agent: review-pr-74' },
      { kind: 'iteration', number: 1, total: 1 },
      { kind: 'phase', text: 'Expanding shell expressions' },
      { kind: 'detail', text: 'cat .sandcastle/craft.md → ~559 tokens' },
      { kind: 'phase', text: 'Expanding shell expressions done (0.1s)' },
    ]);
  });

  test('a run whose time does not parse keeps the text the log wrote', () => {
    expect(parseLog(['--- Run started: soon ---'])).toEqual([
      { kind: 'run', label: 'soon', startedAt: undefined },
    ]);
  });
});

describe('a real implementation run log', () => {
  const lines = fixtureLines('issue-50.log');
  const events = parseLog(lines);

  test('every tool call in the log becomes one event', () => {
    const calls = events.filter((event) => event.kind === 'toolCall');
    expect(calls).toHaveLength(lines.filter((line) => line.startsWith('Bash(')).length);
    expect(calls.every((call) => call.kind === 'toolCall' && call.name === 'Bash')).toBe(true);
  });

  test('a heredoc that writes a Python script stays inside its tool call', () => {
    const formatted = formatLog(lines);
    const index = formatted.findIndex((line) => line.includes("python3 - <<'EOF'"));
    expect(formatted[index]).toMatch(/\(\+69 lines\)<\/>$/);
    expect(formatted[index + 1]).toMatch(/^<yellow>Bash<\/> <dim>echo \$TMPDIR/);
  });

  test('three messages that ran together print on three lines', () => {
    const formatted = formatLog(lines);
    const index = formatted.findIndex((line) => line.startsWith("I've mapped the GitHub adapter"));
    expect(formatted.slice(index, index + 3)).toEqual([
      "I've mapped the GitHub adapter and the contract suite. Now writing <cyan>src/adapters/gitlab.ts</>, starting by sharing the review-draft check between the two adapters.",
      'Now the GitLab adapter itself.',
      'Now the recorded GitLab responses and the fake <cyan>glab</>.',
    ]);
  });
});

describe('a real review run log with two runs', () => {
  const formatted = formatLog(fixtureLines('review-pr-74.log'));

  test('each run gets a header and its verdict a marker', () => {
    expect(formatted.filter((line) => line.includes('Run started'))).toHaveLength(2);
    expect(formatted.filter((line) => line.includes('Changes requested'))).toEqual([
      '<red+bold>✘ Changes requested</>',
    ]);
    expect(formatted.filter((line) => line.includes('Approved'))).toEqual([
      '<green+bold>✔ Approved</>',
    ]);
  });

  test('the bold labels and bullets of the review are styled', () => {
    expect(formatted).toContain(
      "  • <bold>2.1:</> <cyan>install.ts</> and <cyan>service.ts</> make the factory's own clone and run <cyan>npm ci</> in it. They write a plist with <cyan>KeepAlive</> and <cyan>RunAtLoad</> that logs to <cyan>~/Library/Logs/ptal-factory.log</>, then load it with <cyan>launchctl bootstrap</>. Uninstall stops the service and removes the plist. Both check their preconditions and fail with a reason: macOS only, the clone must come from the same origin, and uninstall needs something installed."
    );
  });
});
