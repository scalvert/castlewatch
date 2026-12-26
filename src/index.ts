// castlewatch as a library: the event model, the two input adapters, the
// merger that combines them, and the formatter. The CLI is built on these.
export type {
  AgentEvent,
  DetailEvent,
  IterationEvent,
  PhaseEvent,
  RunEvent,
  TextEvent,
  ToolCallEvent,
  WatchEvent,
} from './model.ts';
export { isAgentEvent } from './model.ts';
export { createLogParser, splitRunOnText, type LogParser } from './adapters/log.ts';
export {
  createStreamAssembler,
  parseStreamEvent,
  type StreamAssembler,
  type StreamEvent,
} from './adapters/events.ts';
export { createMerger, type Merger, type MergerOptions } from './merge.ts';
export {
  commitSubject,
  createFormatter,
  type Formatter,
  type FormatterOptions,
  type Style,
  type StyleFormat,
} from './format.ts';
export {
  createLineParser,
  createLogSource,
  eventsPathFor,
  FileTail,
  type LineParser,
  type Source,
} from './source.ts';
export { VERSION } from './version.ts';
