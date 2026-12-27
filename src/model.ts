/**
 * What castlewatch shows, independent of where it came from. The plain log
 * adapter and the events adapter both turn their input into these, and the
 * formatter turns these into lines for the terminal.
 */
export type WatchEvent =
  RunEvent | IterationEvent | PhaseEvent | DetailEvent | TextEvent | ToolCallEvent;

/**
 * A run began: Sandcastle's `--- Run started: <time> ---` delimiter.
 */
export interface RunEvent {
  readonly kind: 'run';
  /**
   * When the run started, or undefined when the log's time did not parse.
   */
  readonly startedAt: Date | undefined;
  /**
   * The time as the log wrote it, shown when it did not parse.
   */
  readonly label: string;
}

/**
 * An iteration began, such as `Iteration 2/3`.
 */
export interface IterationEvent {
  readonly kind: 'iteration';
  readonly number: number;
  readonly total: number;
}

/**
 * A step of Sandcastle's own, such as `Setting up sandbox` or `Agent started`.
 */
export interface PhaseEvent {
  readonly kind: 'phase';
  readonly text: string;
}

/**
 * An indented line under a phase or the run summary, such as `  Agent: issue-48`
 * or `  npm install`.
 */
export interface DetailEvent {
  readonly kind: 'detail';
  readonly text: string;
}

/**
 * One line of the agent's own text.
 */
export interface TextEvent {
  readonly kind: 'text';
  readonly text: string;
  /**
   * When the agent wrote it, when the input says.
   */
  readonly at?: Date | undefined;
}

/**
 * A tool call the agent made, such as `Bash` with its command.
 */
export interface ToolCallEvent {
  readonly kind: 'toolCall';
  readonly name: string;
  /**
   * The arguments as Sandcastle formats them; may span several lines.
   */
  readonly args: string;
  /**
   * When the agent made it, when the input says.
   */
  readonly at?: Date | undefined;
}

/**
 * The agent's own output: what the events file records and the log mixes in.
 */
export type AgentEvent = TextEvent | ToolCallEvent;

/**
 * Whether an event is the agent's own output rather than Sandcastle's.
 * @param event Any event.
 * @returns True for text and tool calls.
 */
export function isAgentEvent(event: WatchEvent): event is AgentEvent {
  return event.kind === 'text' || event.kind === 'toolCall';
}
