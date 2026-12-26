import { existsSync, fstatSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { styleText } from 'node:util';
import { Command } from 'commander';
import { createFormatter, type Formatter, type StyleFormat } from '../format.ts';
import type { WatchEvent } from '../model.ts';
import { createLineParser, createLogSource, FileTail, type Source } from '../source.ts';
import { VERSION } from '../version.ts';

/**
 * How often a followed file is read for new lines.
 */
const POLL_MS = 250;
/**
 * How often the logs directory is checked for a newer run.
 */
const NEWEST_MS = 1000;

const style = (format: StyleFormat, text: string): string =>
  styleText(format as Parameters<typeof styleText>[0], text, { stream: process.stdout });

const width = (): number => process.stdout.columns || 100;

/**
 * Prints lines to standard output.
 * @param lines The lines, each without its line break.
 */
function print(lines: readonly string[]): void {
  if (lines.length > 0) process.stdout.write(`${lines.join('\n')}\n`);
}

/**
 * Whether standard input is a pipe or a redirected file. Checking for "not a
 * terminal" is not enough: an agent runs commands with no terminal and no
 * input, and it means to follow the newest log.
 * @returns True when there is input to format.
 */
function hasPipedInput(): boolean {
  try {
    const input = fstatSync(0);
    return input.isFIFO() || input.isFile();
  } catch {
    return false;
  }
}

/**
 * The run log in a directory that changed last.
 * @param directory The logs directory.
 * @returns Its path, or undefined when there is none.
 */
export function newestLog(directory: string): string | undefined {
  if (!existsSync(directory)) return undefined;
  let newest: { file: string; changed: number } | undefined;
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.log')) continue;
    const file = path.join(directory, name);
    const changed = statSync(file).mtimeMs;
    if (!newest || changed > newest.changed) newest = { file, changed };
  }
  return newest?.file;
}

/**
 * A source and the formatter that prints it. In follow mode the gutter shows
 * times: the event's own when it has one, and the clock's once the file's
 * history is printed, since the lines read before that may be old.
 */
interface Watched {
  source: Source;
  formatter: Formatter;
  goLive(): void;
}

/**
 * Starts watching a file.
 * @param file A run log, an events file, or any file of their lines.
 * @param isFollowing Whether to show the time gutter.
 * @returns The source and its formatter.
 */
function watch(file: string, isFollowing: boolean): Watched {
  let isLive = false;
  const formatter = createFormatter({
    style,
    width,
    gutter: isFollowing,
    clock: () => (isLive ? new Date() : undefined),
  });
  return { source: sourceFor(file), formatter, goLive: () => (isLive = true) };
}

/**
 * The source for a file: a run log merges the events file beside it, and any
 * other file is read line by line as either kind.
 * @param file The file.
 * @returns Its source.
 */
function sourceFor(file: string): Source {
  if (file.endsWith('.log')) return createLogSource(file);
  const tail = new FileTail(file);
  const parser = createLineParser();
  return {
    read: () => parser.lines(tail.read()),
    end: () => [...parser.lines([...tail.read(), ...tail.end()]), ...parser.end()],
  };
}

/**
 * Prints the events of a source.
 * @param watched The source and its formatter.
 * @param events The events.
 */
function show(watched: Watched, events: readonly WatchEvent[]): void {
  print(events.flatMap((event) => watched.formatter.format(event)));
}

/**
 * Formats standard input until it ends.
 * @returns A promise that settles when the input ends.
 */
async function formatStdin(): Promise<void> {
  const parser = createLineParser();
  const formatter = createFormatter({ style, width });
  const showAll = (events: WatchEvent[]): void =>
    print(events.flatMap((event) => formatter.format(event)));
  let rest = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    const lines = (rest + String(chunk)).split('\n');
    rest = lines.pop() ?? '';
    showAll(parser.lines(lines));
  }
  showAll([...parser.lines(rest === '' ? [] : [rest]), ...parser.end()]);
}

/**
 * Prints a file, then, when following, what is added to it.
 * @param file The file.
 * @param isFollowing Whether to keep reading.
 */
function watchFile(file: string, isFollowing: boolean): void {
  const watched = watch(file, isFollowing);
  if (!isFollowing) {
    show(watched, [...watched.source.read(), ...watched.source.end()]);
    return;
  }
  show(watched, watched.source.read());
  watched.goLive();
  setInterval(() => show(watched, watched.source.read()), POLL_MS);
}

/**
 * Follows the newest run log in a directory, switching when a newer one starts.
 * Each file keeps its own reader, so going back to a log, as when the
 * implementer fixes what a review found, continues it instead of printing it
 * again.
 * @param directory The logs directory.
 */
function watchNewest(directory: string): void {
  const watchers = new Map<string, Watched>();
  let current: { file: string; watched: Watched } | undefined;

  const check = (): void => {
    const file = newestLog(directory);
    if (!file || file === current?.file) return;
    if (current) show(current.watched, current.watched.source.read());
    print(['', style(['bold', 'blue'], `▶ Following ${file}`)]);
    let watched = watchers.get(file);
    if (watched) {
      show(watched, watched.source.read());
    } else {
      watched = watch(file, true);
      show(watched, watched.source.read());
      watched.goLive();
      watchers.set(file, watched);
    }
    current = { file, watched };
  };

  check();
  if (!current) print([style('dim', `Waiting for a run log in ${directory}`)]);
  setInterval(() => {
    if (current) show(current.watched, current.watched.source.read());
  }, POLL_MS);
  setInterval(check, NEWEST_MS);
}

/**
 * Runs the command line.
 * @param argv The arguments after the program's name.
 * @returns The exit code, once the command has finished or started following.
 */
export async function main(argv: readonly string[]): Promise<number> {
  // A reader that closes the pipe early, such as `head`, ends the watch quietly.
  // Exiting is the only way to stop the timers that follow files from here.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    // eslint-disable-next-line unicorn/no-process-exit
    if (error.code === 'EPIPE') process.exit(0);
    throw error;
  });

  let exitCode = 0;
  const program = new Command()
    .name('castlewatch')
    .description(
      'Follow a Sandcastle run in a readable, colored stream. With no file, follows the newest\n' +
        'run log and switches when a newer one starts. Input on a pipe is formatted until it ends.'
    )
    .version(VERSION)
    .argument('[file]', 'a run log or events file to print, then follow')
    .option('--logs <directory>', 'the directory of run logs', '.sandcastle/logs')
    .option('--no-follow', 'print what is there and exit')
    .showHelpAfterError()
    .action(async (file: string | undefined, options: { logs: string; follow: boolean }) => {
      if (file !== undefined) {
        if (!existsSync(file)) {
          console.error(`castlewatch: ${file} does not exist.`);
          exitCode = 1;
          return;
        }
        watchFile(file, options.follow);
        return;
      }
      if (hasPipedInput()) {
        await formatStdin();
        return;
      }
      if (!options.follow) {
        const newest = newestLog(options.logs);
        if (!newest) {
          console.error(
            `castlewatch: no run logs in ${options.logs}. Run castlewatch from the root of a ` +
              'repository that uses Sandcastle, or pass --logs <directory>.'
          );
          exitCode = 1;
          return;
        }
        watchFile(newest, false);
        return;
      }
      watchNewest(options.logs);
    });

  await program.parseAsync(argv, { from: 'user' });
  return exitCode;
}
