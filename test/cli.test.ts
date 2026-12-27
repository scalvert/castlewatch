// The castlewatch command, run as a process through bintastic in each of its
// three modes: following the newest run log, following one file, and
// formatting a pipe. Tests run the TypeScript source; `npm run test:package`
// runs the built bin as npm installs it.
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBintastic, type BintasticProject, type ResultPromise } from 'bintastic';
import { fixturePath } from './helpers.ts';

const CLI = fileURLToPath(new URL('../src/cli/main.ts', import.meta.url));

/**
 * Node options that run a TypeScript file by stripping its types. The flag is
 * the default from Node 22.18 on; --no-warnings keeps stderr to the program's
 * own output.
 */
const STRIP_TYPES = ['--experimental-strip-types', '--no-warnings'];

/**
 * Plain output whatever the environment says about color.
 */
const ENV = { NO_COLOR: '1', FORCE_COLOR: undefined };

const { setupProject, teardownProject, runBin } = createBintastic({ binPath: CLI });

// This test's project, and the logs directory inside it.
const current = {} as { project: BintasticProject; logs: string };

beforeEach(async () => {
  current.project = await setupProject();
  current.logs = path.join(current.project.baseDir, '.sandcastle', 'logs');
  mkdirSync(current.logs, { recursive: true });
});

afterEach(() => {
  teardownProject();
});

const RUN = ['--- Run started: 2026-12-26T19:00:00.000Z ---', 'Iteration 1/1', 'Agent started'];

/**
 * Starts castlewatch with no standard input, as an agent or a terminal would,
 * in the project's directory.
 * @param cliArguments The arguments.
 * @returns The running process and a function that waits for its output.
 */
function start(cliArguments: string[]): {
  child: ResultPromise;
  waitFor: (text: string) => Promise<string>;
} {
  const child = runBin(...cliArguments, {
    cwd: current.project.baseDir,
    nodeOptions: STRIP_TYPES,
    env: ENV,
    stdin: 'ignore',
    reject: false,
  });
  let output = '';
  const waiters: { text: string; resolve: (output: string) => void }[] = [];
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    for (let index = waiters.length - 1; index >= 0; index--) {
      const waiter = waiters[index];
      if (!waiter || !output.includes(waiter.text)) continue;
      waiters.splice(index, 1);
      waiter.resolve(output);
    }
  });
  const waitFor = (text: string): Promise<string> =>
    output.includes(text)
      ? Promise.resolve(output)
      : new Promise((resolve) => {
          waiters.push({ text, resolve });
        });
  return { child, waitFor };
}

/**
 * Marks a file as changed at a given second, so which log is newest does not
 * depend on how fast the test writes.
 * @param file The file.
 * @param seconds Seconds since the epoch.
 */
function touch(file: string, seconds: number): void {
  utimesSync(file, seconds, seconds);
}

describe('usage', () => {
  test('--help describes the three modes', async () => {
    const result = await runBin('--help', { nodeOptions: STRIP_TYPES, env: ENV });
    expect(result.stdout).toMatch(/^Usage: castlewatch \[options\] \[file\]/);
    expect(result.stdout).toContain('--no-follow');
  });

  test('a file that does not exist is an error that names it', async () => {
    const result = await runBin('missing.log', {
      cwd: current.project.baseDir,
      nodeOptions: STRIP_TYPES,
      env: ENV,
      reject: false,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('castlewatch: missing.log does not exist.');
  });

  test('with no logs and --no-follow, the error says where to run it', async () => {
    const result = await runBin('--no-follow', '--logs', 'nowhere', {
      cwd: current.project.baseDir,
      nodeOptions: STRIP_TYPES,
      env: ENV,
      stdin: 'ignore',
      reject: false,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('no run logs in nowhere');
  });
});

/**
 * Runs castlewatch with standard input redirected from a file, as a shell's
 * `<` does. A shell's `|` gives a FIFO, which castlewatch treats the same way;
 * execa's own `input` option would give a socket, which castlewatch does not
 * take for input, since a parent process may leave such a pipe open and empty.
 * @param input What standard input holds.
 * @returns The result.
 */
async function runWithInput(
  input: string
): Promise<{ exitCode?: number | undefined; stdout: string }> {
  const file = path.join(current.project.baseDir, 'input.txt');
  writeFileSync(file, input);
  // The descriptor itself, since execa would copy a named file through a pipe.
  const descriptor = openSync(file, 'r');
  try {
    // execa's types name only descriptors 0 to 9, though it passes any one on.
    const stdin = descriptor as 3;
    const result = await runBin({ nodeOptions: STRIP_TYPES, env: ENV, stdin });
    return { exitCode: result.exitCode, stdout: String(result.stdout) };
  } finally {
    closeSync(descriptor);
  }
}

describe('a pipe', () => {
  test('a run log on standard input is formatted, and the command exits at its end', async () => {
    const result = await runWithInput(
      [
        ...RUN,
        'Bash(npm test',
        ')',
        'Tests pass.Committing now.',
        '<promise>COMPLETE</promise>',
      ].join('\n')
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout.split('\n')).toEqual([
      '',
      `━━ Run started ${new Date('2026-12-26T19:00:00.000Z').toLocaleString()} ━━`,
      '▸ Iteration 1 of 1',
      '· Agent started',
      '',
      'Bash npm test (+1 line)',
      '',
      'Tests pass.',
      'Committing now.',
      '✔ Complete',
    ]);
  });

  test('an events file on standard input is formatted too', async () => {
    const timestamp = '2026-12-26T19:00:01.000Z';
    const result = await runWithInput(
      [
        JSON.stringify({ type: 'text', message: 'Checking.', iteration: 1, timestamp }),
        JSON.stringify({
          type: 'toolCall',
          name: 'Bash',
          formattedArgs: 'ls',
          iteration: 1,
          timestamp,
        }),
      ].join('\n')
    );
    expect(result.stdout.split('\n')).toEqual(['Checking.', '', 'Bash ls']);
  });

  test('a shell pipe is formatted', () => {
    const command = String.raw`printf 'Agent started\nBash(ls)\n' | node ${STRIP_TYPES.join(' ')} '${CLI}'`;
    const result = spawnSync('bash', ['-o', 'pipefail', '-c', command], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    expect(result.stdout).toBe('· Agent started\n\nBash ls\n');
    expect(result.status).toBe(0);
  });

  test('a reader that closes the pipe early ends castlewatch quietly', () => {
    const big = path.join(current.project.baseDir, 'big.log');
    writeFileSync(big, `${'Line of text.\n'.repeat(200_000)}`);
    const command = `node ${STRIP_TYPES.join(' ')} '${CLI}' --no-follow '${big}' | head -n 1`;
    const result = spawnSync('bash', ['-o', 'pipefail', '-c', command], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    expect(result.stdout).toBe('Line of text.\n');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

describe('one file', () => {
  test('castlewatch prints the file, then what is added to it, with times', async () => {
    const log = path.join(current.logs, 'issue-7.log');
    writeFileSync(log, [...RUN, 'Reading the code.', ''].join('\n'));
    const { child, waitFor } = start([log]);
    await waitFor('Reading the code.');
    appendFileSync(log, 'Bash(npm test)\n');
    const output = await waitFor('Bash npm test');
    child.kill();
    // The history has no times; what arrived while following has one.
    expect(output).toContain('         Reading the code.');
    expect(output).toMatch(/\n\d\d:\d\d:\d\d Bash npm test\n/);
  });

  test('--no-follow prints the file and exits', async () => {
    const log = path.join(current.logs, 'review-pr-74.log');
    copyFileSync(fixturePath('review-pr-74.log'), log);
    const result = await runBin(log, '--no-follow', { nodeOptions: STRIP_TYPES, env: ENV });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('✘ Changes requested');
    expect(result.stdout).toContain('✔ Approved');
  });
});

describe('the newest run log', () => {
  test('castlewatch follows the newest log, switches to a newer one, and continues an old one on return', async () => {
    const first = path.join(current.logs, 'issue-7.log');
    const second = path.join(current.logs, 'review-pr-8.log');
    writeFileSync(first, [...RUN, 'Implementing.', ''].join('\n'));
    touch(first, 1_000_000);
    const { child, waitFor } = start([]);
    await waitFor('Implementing.');

    writeFileSync(second, [...RUN, 'Reviewing.', ''].join('\n'));
    touch(second, 1_000_100);
    await waitFor('Reviewing.');

    appendFileSync(first, 'Fixing the review.\n');
    touch(first, 1_000_200);
    const output = await waitFor('Fixing the review.');
    child.kill();

    expect(output.match(/▶ Following .*\n/g)).toEqual([
      `▶ Following ${path.join('.sandcastle', 'logs', 'issue-7.log')}\n`,
      `▶ Following ${path.join('.sandcastle', 'logs', 'review-pr-8.log')}\n`,
      `▶ Following ${path.join('.sandcastle', 'logs', 'issue-7.log')}\n`,
    ]);
    // Going back continues the first log instead of printing it again.
    expect(output.match(/Implementing\./g)).toHaveLength(1);
  });

  test('with no logs yet, castlewatch waits for one', async () => {
    const { child, waitFor } = start([]);
    await waitFor('Waiting for a run log in .sandcastle/logs');
    writeFileSync(path.join(current.logs, 'issue-9.log'), [...RUN, 'Started.', ''].join('\n'));
    await waitFor('Started.');
    child.kill();
  });

  test('--no-follow prints the newest log and exits', async () => {
    writeFileSync(path.join(current.logs, 'old.log'), 'Old.\n');
    touch(path.join(current.logs, 'old.log'), 1_000_000);
    writeFileSync(path.join(current.logs, 'new.log'), 'New.\n');
    const result = await runBin('--no-follow', {
      cwd: current.project.baseDir,
      nodeOptions: STRIP_TYPES,
      env: ENV,
      stdin: 'ignore',
    });
    expect(result.stdout).toBe('New.');
    expect(readFileSync(path.join(current.logs, 'old.log'), 'utf8')).toBe('Old.\n');
  });
});
