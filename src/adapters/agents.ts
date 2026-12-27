/**
 * What a raw line of agent output can tell castlewatch that Sandcastle's text
 * and tool call events do not: the calls Sandcastle leaves out, how each tool
 * call ended, and the totals of the agent's session.
 */
export type RawRecord = ToolCallRecord | ToolResultRecord | SessionRecord;

/**
 * A tool call that Sandcastle does not report, in the shape of its own
 * `toolCall` event.
 */
export interface ToolCallRecord {
  readonly type: 'toolCall';
  readonly name: string;
  readonly formattedArgs: string;
}

/**
 * The Claude Code tools whose calls Sandcastle reports as `toolCall` events, as
 * of `@ai-hero/sandcastle` 0.20. It leaves out the rest, such as Read, Edit and
 * Write, so the reader reports those itself.
 */
const SANDCASTLE_TOOLS = new Set(['Bash', 'WebSearch', 'WebFetch', 'Agent', 'Skill']);

/**
 * How one tool call ended.
 */
export interface ToolResultRecord {
  readonly type: 'toolResult';
  readonly name: string;
  readonly target: string;
  readonly isOk: boolean;
  readonly exitCode?: number;
  readonly isRefused?: boolean;
  readonly output?: string;
  readonly durationMs?: number;
}

/**
 * The totals of one agent session.
 */
export interface SessionRecord {
  readonly type: 'session';
  readonly calls: number;
  readonly failed: number;
  readonly durationMs?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
}

/**
 * Reads the raw output of an agent command, line by line.
 */
export interface RawReader {
  /**
   * Reads one line.
   * @param line A line of the agent command's output.
   * @param at When Sandcastle received it.
   * @returns The records the line completes.
   */
  line(line: string, at: Date): RawRecord[];
}

/**
 * The most of a failed call's output that a record keeps. Output can hold
 * anything a command printed, secrets included, and a viewer needs only enough
 * to say why the call failed.
 */
const MAX_OUTPUT_LINES = 3;
const MAX_OUTPUT_CHARACTERS = 300;

/**
 * Keeps the start of a failed call's output.
 * @param text The output.
 * @returns At most a few short lines, or undefined when there is none.
 */
function excerpt(text: string): string | undefined {
  const lines = text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
    .slice(0, MAX_OUTPUT_LINES);
  const kept = lines.join('\n');
  if (kept === '') return undefined;
  return kept.length > MAX_OUTPUT_CHARACTERS
    ? `${kept.slice(0, MAX_OUTPUT_CHARACTERS - 1)}…`
    : kept;
}

/**
 * Narrows a value to a record of fields.
 * @param value Any value.
 * @returns The value as a record, or undefined when it is not an object.
 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Reads a number field.
 * @param record The record.
 * @param key The field.
 * @returns The number, or undefined when the field holds none.
 */
function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Reads a string field.
 * @param record The record.
 * @param key The field.
 * @returns The string, or undefined when the field holds none.
 */
function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Sums number fields, skipping missing ones.
 * @param record The record.
 * @param keys The fields.
 * @returns The sum, or undefined when none of the fields holds a number.
 */
function sumFields(
  record: Record<string, unknown> | undefined,
  keys: string[]
): number | undefined {
  const values = keys.map((key) => numberField(record, key)).filter((value) => value !== undefined);
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) : undefined;
}

/**
 * What a tool call ran or read: a shell command, a file path, or its input.
 * @param name The tool.
 * @param input Its input.
 * @returns One line naming it.
 */
function targetOf(name: string, input: Record<string, unknown> | undefined): string {
  const target =
    stringField(input, 'command') ??
    stringField(input, 'file_path') ??
    stringField(input, 'path') ??
    stringField(input, 'pattern') ??
    stringField(input, 'url') ??
    JSON.stringify(input ?? {});
  return target.split('\n', 1)[0] ?? name;
}

/**
 * Removes the shell that Codex wraps each command in, as in
 * `/bin/zsh -lc 'sh check.sh'`, so the command reads as the agent wrote it.
 * @param command The command as Codex reports it.
 * @returns The command inside the wrapper.
 */
export function unwrapShell(command: string): string {
  const match = /^\S*\b(?:ba|z)?sh -lc (?:'([\s\S]*)'|"([\s\S]*)"|(\S+))$/.exec(command);
  if (!match) return command;
  const [, single, double, bare] = match;
  if (single !== undefined) return single.replaceAll(String.raw`'\''`, "'");
  if (double !== undefined) return double.replaceAll(/\\([\\"$`])/g, '$1');
  return bare ?? command;
}

/**
 * The text of a Claude Code tool result, whose content is a string or a list
 * of blocks.
 * @param content The result's content.
 * @returns Its text.
 */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => stringField(asRecord(block), 'text') ?? '')
    .filter((text) => text !== '')
    .join('\n');
}

/**
 * A path from a directory, when the path is inside it.
 * @param directory The directory, if known.
 * @param target A path, or any other target.
 * @returns The path from the directory, or the target unchanged.
 */
function relativeTo(directory: string | undefined, target: string): string {
  if (!directory) return target;
  const prefix = directory.endsWith('/') ? directory : `${directory}/`;
  return target.startsWith(prefix) ? target.slice(prefix.length) : target;
}

interface OpenCall {
  name: string;
  target: string;
  startedAt: number;
}

/**
 * Creates a reader for the output of Claude Code's `--output-format
 * stream-json` and Codex's `exec --json`, the commands Sandcastle runs. Each
 * agent's lines have their own shape, so the reader tells them apart line by
 * line and skips any line it does not know.
 *
 * Neither format is a published contract, so the reader uses only the fields it
 * needs and treats every one of them as optional. Durations come from when
 * Sandcastle received each line, because Codex's lines carry no time.
 * @returns The reader.
 */
export function createRawReader(): RawReader {
  const open = new Map<string, OpenCall>();
  // Claude Code names files by absolute path; inside its working directory,
  // the path from there is shorter and says the same.
  let cwd: string | undefined;
  let calls = 0;
  let failed = 0;
  let sessionStart: number | undefined;

  const result = (
    id: string,
    at: Date,
    outcome: { isOk: boolean; exitCode?: number; isRefused?: boolean; output?: string }
  ): RawRecord[] => {
    const call = open.get(id);
    if (!call) return [];
    open.delete(id);
    calls += 1;
    if (!outcome.isOk) failed += 1;
    const output =
      outcome.isOk || outcome.output === undefined ? undefined : excerpt(outcome.output);
    return [
      {
        type: 'toolResult',
        name: call.name,
        target: call.target,
        isOk: outcome.isOk,
        ...(outcome.exitCode !== undefined && { exitCode: outcome.exitCode }),
        ...(outcome.isRefused && { isRefused: true }),
        ...(output !== undefined && { output }),
        durationMs: at.getTime() - call.startedAt,
      },
    ];
  };

  const session = (
    at: Date,
    totals: { durationMs?: number; inputTokens?: number; outputTokens?: number; costUsd?: number }
  ): RawRecord[] => {
    const durationMs =
      totals.durationMs ?? (sessionStart === undefined ? undefined : at.getTime() - sessionStart);
    const record: SessionRecord = {
      type: 'session',
      calls,
      failed,
      ...(durationMs !== undefined && { durationMs }),
      ...(totals.inputTokens !== undefined && { inputTokens: totals.inputTokens }),
      ...(totals.outputTokens !== undefined && { outputTokens: totals.outputTokens }),
      ...(totals.costUsd !== undefined && { costUsd: totals.costUsd }),
    };
    calls = 0;
    failed = 0;
    sessionStart = undefined;
    open.clear();
    return [record];
  };

  const claudeContent = (event: Record<string, unknown>, at: Date): RawRecord[] => {
    // A subagent's lines carry the call that started it. Sandcastle shows only
    // the main agent's work, so these are skipped to keep the counts the same.
    if (stringField(event, 'parent_tool_use_id') !== undefined) return [];
    const message = asRecord(event.message);
    const content = Array.isArray(message?.content) ? message.content : [];
    const out: RawRecord[] = [];
    for (const item of content) {
      const block = asRecord(item);
      const id = stringField(block, 'id') ?? stringField(block, 'tool_use_id');
      if (!block || !id) continue;
      if (block.type === 'tool_use') {
        const name = stringField(block, 'name') ?? 'tool';
        const target = relativeTo(cwd, targetOf(name, asRecord(block.input)));
        open.set(id, { name, target, startedAt: at.getTime() });
        if (!SANDCASTLE_TOOLS.has(name))
          out.push({ type: 'toolCall', name, formattedArgs: target });
      } else if (block.type === 'tool_result') {
        const text = resultText(block.content);
        const exit = /^(?:Error: )?Exit code (\d+)\n?/.exec(text);
        const meta = Array.isArray(event.tool_result_meta) ? event.tool_result_meta : [];
        const isRefused = meta.some(
          (entry) =>
            stringField(asRecord(entry), 'id') === id &&
            stringField(asRecord(entry), 'non_execution_kind') !== undefined
        );
        out.push(
          ...result(id, at, {
            isOk: block.is_error !== true,
            ...(exit && { exitCode: Number(exit[1]) }),
            ...(isRefused && { isRefused }),
            output: exit ? text.slice(exit[0].length) : text.replace(/^Error: /, ''),
          })
        );
      }
    }
    return out;
  };

  const claude = (event: Record<string, unknown>, at: Date): RawRecord[] => {
    if (event.type === 'system' && event.subtype === 'init') {
      sessionStart = at.getTime();
      cwd = stringField(event, 'cwd');
      return [];
    }
    if (event.type === 'assistant' || event.type === 'user') return claudeContent(event, at);
    if (event.type !== 'result') return [];
    const usage = asRecord(event.usage);
    const inputTokens = sumFields(usage, [
      'input_tokens',
      'cache_creation_input_tokens',
      'cache_read_input_tokens',
    ]);
    const outputTokens = numberField(usage, 'output_tokens');
    const durationMs = numberField(event, 'duration_ms');
    const costUsd = numberField(event, 'total_cost_usd');
    return session(at, {
      ...(durationMs !== undefined && { durationMs }),
      ...(inputTokens !== undefined && { inputTokens }),
      ...(outputTokens !== undefined && { outputTokens }),
      ...(costUsd !== undefined && { costUsd }),
    });
  };

  const codex = (event: Record<string, unknown>, at: Date): RawRecord[] => {
    if (event.type === 'turn.started') {
      sessionStart ??= at.getTime();
      return [];
    }
    if (event.type === 'turn.completed' || event.type === 'turn.failed') {
      const usage = asRecord(event.usage);
      const inputTokens = numberField(usage, 'input_tokens');
      const outputTokens = numberField(usage, 'output_tokens');
      return session(at, {
        ...(inputTokens !== undefined && { inputTokens }),
        ...(outputTokens !== undefined && { outputTokens }),
      });
    }
    const item = asRecord(event.item);
    const id = stringField(item, 'id');
    if (!item || !id || item.type !== 'command_execution') return [];
    const command = unwrapShell(stringField(item, 'command') ?? '');
    if (event.type === 'item.started') {
      open.set(id, {
        name: 'Bash',
        target: command.split('\n', 1)[0] ?? '',
        startedAt: at.getTime(),
      });
      return [];
    }
    if (event.type !== 'item.completed') return [];
    if (!open.has(id)) {
      open.set(id, {
        name: 'Bash',
        target: command.split('\n', 1)[0] ?? '',
        startedAt: at.getTime(),
      });
    }
    const exitCode = numberField(item, 'exit_code');
    const output = stringField(item, 'aggregated_output');
    return result(id, at, {
      isOk: item.status === 'completed' && (exitCode === undefined || exitCode === 0),
      ...(exitCode !== undefined && { exitCode }),
      ...(output !== undefined && { output }),
    });
  };

  return {
    line: (line, at) => {
      if (!line.startsWith('{')) return [];
      let event: Record<string, unknown> | undefined;
      try {
        event = asRecord(JSON.parse(line));
      } catch {
        return [];
      }
      const type = stringField(event, 'type');
      if (!event || !type) return [];
      return /^(?:thread|turn|item)\./.test(type) ? codex(event, at) : claude(event, at);
    },
  };
}
