# castlewatch

castlewatch shows a [Sandcastle](https://www.npmjs.com/package/@ai-hero/sandcastle) run in your terminal as a readable, colored stream, so you can follow what an agent is doing without reading `tail -f` output of the raw run log.

```sh
npx castlewatch
```

Run it from the root of any repository that uses Sandcastle. It follows the newest log in `.sandcastle/logs/` and switches when a newer run starts. Each tool call takes one dim line, Sandcastle's own steps are dimmed, and the agent's notes print as plain text with their Markdown bold, code and bullets styled. The completion signal and a review's verdict get colored markers, and while castlewatch follows a file, a time gutter shows when each new block started.

This is castlewatch printing a real run, in which an agent implemented an issue and committed it. The `⋮` marks show where the picture skips part of the run.

![castlewatch printing a Sandcastle run: the run header, Sandcastle's dimmed steps, one line per tool call, the agent's notes, a commit subject and the completion marker](docs/example.svg)

The same run's log looks like this. Each tool call prints in full, a shell heredoc prints every line of its script, and one note from the agent runs straight into the next:

```text
Agent started
Bash(ls src/adapters test test/* openspec/changes/move-review-skills-into-ptal openspec/changes/move-review-skills-into-ptal/specs/*; grep -n host schema/*.json | head; cat openspec/changes/move-review-skills-into-ptal/tasks.md; git diff --stat)
Bash(cat src/adapters/host.ts src/adapters/github.ts test/host-contract.ts test/host-contract-github.test.ts; wc -l test/github-recorded.ts test/github-adapter.test.ts; ls test/fixtures/github)
[...]
Bash(mkdir -p test/fixtures/gitlab && python3 - <<'EOF'
import json
[66 more lines of Python]
EOF
ls test/fixtures/gitlab)
Bash(echo $TMPDIR; mkdir -p "$TMPDIR/gl-gen")
I'll write the fixture JSON directly instead.Now the fake `glab` and the GitLab contract test.
```

## Results, failures and totals with one line of setup

castlewatch works with no setup, because every Sandcastle repository already has its run logs. A plain log does not mark where a tool call ends, though, and the agent's messages arrive in it as chunks with no line break between them, so castlewatch has to infer both. It counts parentheses, skipping quoted text and heredoc bodies in shell commands, and it splits text where one sentence ends and a capital letter starts the next. On the logs it was tested against, that finds every tool call, but it is a guess.

The log also records only what the agent ran, not what happened. It has no exit codes, no output, and no Read, Write or Edit calls, because Sandcastle reports only Bash, WebSearch, WebFetch, Agent and Skill calls. For exact output, failed calls and session totals, pass the `logging` option that `withEvents` returns to Sandcastle's `run`:

```ts
import { run } from '@ai-hero/sandcastle';
import { withEvents } from 'castlewatch/sandcastle';

await run({
  // ...your other options
  logging: withEvents('.sandcastle/logs/issue-42.log'),
});
```

Sandcastle still writes the run log to that path. `withEvents` also records each of the agent's text chunks and tool calls, through Sandcastle's `onAgentStreamEvent`, as one JSON line in an events file beside the log: `.sandcastle/logs/issue-42.events.jsonl`. castlewatch takes the run, its iterations and Sandcastle's phases from the log, and the agent's output from the events file whenever that file has events for the stretch it is printing. Runs from before you added `withEvents` still print from the log.

`withEvents` also reads the agent command's own output, which Sandcastle passes on as raw events, for Claude Code and Codex. From it, castlewatch shows each call Sandcastle leaves out, such as an Edit or a Write, and marks each failed call in red with its exit code and the first lines of its output. When a refused call never ran, it says so. When the agent's session ends, a summary line gives its tool calls, failures, time, tokens and, for Claude Code, cost.

![castlewatch printing a Claude Code session with withEvents: a refused command, a failed check with its exit code and output, a Write call, and the session's totals](docs/results.svg)

The events file never holds the raw output itself, which repeats the session's whole context, host paths included, and every byte a command printed. It gets each call's outcome, at most three lines of a failed call's output, and each session's totals. Neither agent publishes its output format as a contract, so a line castlewatch doesn't recognize is skipped, and the run still prints from Sandcastle's events and the log. Other agents, such as Cursor and Copilot, print as before, without results.

`withEvents` takes a second argument for your own `onAgentStreamEvent` handler, which it calls first with every event, and for Sandcastle's `verbose` setting.

## Usage

```text
castlewatch                   follow the newest run log, switching when a newer one starts
castlewatch <file>            print a run log or events file, then follow it
<command> | castlewatch       format what arrives on the pipe, then exit
castlewatch --no-follow       print the newest run log and exit
castlewatch --logs <dir>      look for run logs in another directory
```

When castlewatch goes back to a log it followed earlier, as when the implementer fixes what a review found, it continues that log instead of printing it again. Input counts as piped only when standard input is a pipe or a file, so an agent that runs `castlewatch` with no terminal and no input follows the newest log instead of waiting for input that never comes. castlewatch exits quietly when the reader of its output goes away, as with `castlewatch | head`.

Colors come from Node's `styleText`, so `NO_COLOR` turns them off and a pipe gets plain text.

## As a library

The `castlewatch` module exports the pieces the command is built on: an event model, a parser for plain run logs, a reader for events files, the merger that combines the two, and the formatter. You can use them to show a run somewhere other than a terminal.

## Develop

```sh
npm install
npm test
npm run lint
npm run typecheck
npm run format:check
```

`npm run test:all` also builds the package and smoke-tests the packed tarball. After a change to the output, `npm run example` redraws the pictures in this README from the run logs in `test/fixtures/`.

## License

MIT
