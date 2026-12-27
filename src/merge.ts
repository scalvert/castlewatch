import { createStreamAssembler, type StreamEvent } from './adapters/events.ts';
import { isAgentEvent, type WatchEvent } from './model.ts';

/**
 * Combines a run log with its events file.
 *
 * Only the log has Sandcastle's own steps (the run, its iterations and phases),
 * and only the events file has the agent's output with exact boundaries. So the
 * log gives the structure, and in each stretch between `Agent started` and
 * the end of that agent's turn, the agent's output comes from the events file
 * when that file has events for it. A stretch with none, such as a run from
 * before the events file existed, keeps what the log parser inferred.
 *
 * An event belongs to the run whose start time comes last before its
 * timestamp, and to the iteration it names. Both clocks are the host's, since
 * Sandcastle writes the log and sends the events from the same process.
 */
export interface Merger {
  /**
   * Says that an events file exists, so each stretch the log opens from now on
   * waits for its events. Before this, a stretch uses the log's output at once.
   */
  expectEvents(): void;
  /**
   * Records when a run started, before its lines arrive, so that an event can be
   * matched to its run while an earlier run's lines are still being read.
   */
  noteRunStart(at: Date): void;
  /**
   * Adds events read from the events file, in order.
   */
  addStreamEvents(events: StreamEvent[]): WatchEvent[];
  /**
   * Adds events parsed from the log, in order.
   */
  addLogEvents(events: WatchEvent[]): WatchEvent[];
  /**
   * Gives up waiting for the events of the open stretch once it has waited long
   * enough, and prints what the log parser inferred for it instead.
   */
  tick(): WatchEvent[];
  /**
   * Ends the input.
   */
  end(): WatchEvent[];
}

/**
 * Options for {@link createMerger}.
 */
export interface MergerOptions {
  /**
   * The current time in milliseconds; a fake one in tests.
   */
  now?: () => number;
  /**
   * How long a stretch waits for its events before it uses the log's.
   */
  waitMs?: number;
}

const STRETCH_ENDS = [
  /^Agent stopped$/,
  /^Capturing session/,
  /^Collecting commits/,
  /^Agent signaled completion/,
  /^Run complete:/,
];

interface Stretch {
  iteration: number;
  mode: 'waiting' | 'events' | 'log';
  held: WatchEvent[];
  heldSince: number | undefined;
}

/**
 * Creates a merger for one log and its events file.
 * @param options The clock and how long to wait for events.
 * @returns The merger.
 */
export function createMerger(options: MergerOptions = {}): Merger {
  const now = options.now ?? Date.now;
  const waitMs = options.waitMs ?? 3000;
  const assembler = createStreamAssembler();
  const runStarts: number[] = [];
  const queue: StreamEvent[] = [];
  let runStart = -Infinity;
  let iteration = 1;
  let stretch: Stretch | undefined;
  let isEventsExpected = false;

  const noteRunStart = (at: Date): void => {
    const time = at.getTime();
    if (!runStarts.includes(time)) {
      runStarts.push(time);
      runStarts.sort((a, b) => a - b);
    }
  };

  /**
   * The start of the run after the current one.
   * @returns Its time, or Infinity when no later run has been seen.
   */
  const nextRunStart = (): number => runStarts.find((start) => start > runStart) ?? Infinity;

  /**
   * Gives the stretch its queued events, stopping at the first that belongs later.
   * @returns The agent's output that the stretch takes from them.
   */
  const pump = (): WatchEvent[] => {
    const out: WatchEvent[] = [];
    while (queue.length > 0) {
      const event = queue[0]!;
      const time = event.timestamp.getTime();
      if (time < runStart) {
        queue.shift();
        continue;
      }
      if (!stretch || time >= nextRunStart()) break;
      if (event.iteration < stretch.iteration) {
        queue.shift();
        continue;
      }
      if (event.iteration > stretch.iteration) break;
      queue.shift();
      if (stretch.mode === 'log') continue;
      if (event.type === 'raw') continue;
      stretch.mode = 'events';
      stretch.held = [];
      for (const assembled of assembler.add(event)) out.push(assembled);
    }
    return out;
  };

  const useLog = (): WatchEvent[] => {
    if (!stretch || stretch.mode !== 'waiting') return [];
    stretch.mode = 'log';
    const held = stretch.held;
    stretch.held = [];
    return held;
  };

  const closeStretch = (): WatchEvent[] => {
    if (!stretch) return [];
    const out = [...pump(), ...assembler.flush(), ...useLog()];
    stretch = undefined;
    return out;
  };

  const addLogEvent = (event: WatchEvent): WatchEvent[] => {
    switch (event.kind) {
      case 'run': {
        const out = closeStretch();
        if (event.startedAt) {
          noteRunStart(event.startedAt);
          runStart = event.startedAt.getTime();
        }
        iteration = 1;
        return [...out, event];
      }
      case 'iteration': {
        const out = closeStretch();
        iteration = event.number;
        return [...out, event];
      }
      case 'phase': {
        if (event.text === 'Agent started') {
          const out = closeStretch();
          stretch = {
            iteration,
            mode: isEventsExpected ? 'waiting' : 'log',
            held: [],
            heldSince: undefined,
          };
          return [...out, event, ...pump()];
        }
        if (STRETCH_ENDS.some((pattern) => pattern.test(event.text))) {
          return [...closeStretch(), event];
        }
        return [event];
      }
      default: {
        if (!stretch || !isAgentEvent(event) || stretch.mode === 'log') return [event];
        if (stretch.mode === 'events') return [];
        stretch.held.push(event);
        stretch.heldSince ??= now();
        return [];
      }
    }
  };

  return {
    expectEvents: () => {
      isEventsExpected = true;
    },
    noteRunStart,
    addStreamEvents: (events) => {
      queue.push(...events);
      return pump();
    },
    addLogEvents: (events) => events.flatMap((event) => addLogEvent(event)),
    tick: () => {
      if (stretch?.mode !== 'waiting' || stretch.heldSince === undefined) return [];
      return now() - stretch.heldSince >= waitMs ? useLog() : [];
    },
    end: closeStretch,
  };
}
