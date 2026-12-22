# opencode-compaction-reminder

An [OpenCode](https://opencode.ai) V2 server plugin that warns the agent when automatic compaction is about to happen.

When a session's context reaches **95% of the auto-compaction threshold**, the plugin adds a short hidden reminder to each request sent to the model. The agent then has a chance to save important state before older conversation is replaced by a summary. The reminder also explains what compaction is and tells the agent to keep working: compaction happens between two steps, so there is no reason to end the turn or to ask the user to say "continue". After a compaction, the reminder stops.

## The hidden message

> **This message is sent to the model only. The user never sees it.**
> It is not shown in the chat, not stored in the session history, and not visible in any OpenCode interface. Only the model reads it, as part of the request.

This is the exact text the model receives (numbers vary per session):

```text
<system-reminder>
Context is at ~95% of the auto-compaction threshold (342000 of 360000 tokens; ~18000 left). This is an automatic status notice. The user did not write it, and it is not a reason to stop.

What compaction is: between two steps of your turn, OpenCode replaces the older conversation with a summary, and you go on with the same task in the same session. Files, background commands and subagents are not affected. It needs nothing from you or the user. Ending your turn does not help it: the work just sits idle until the user writes again.

What to do: if something important is not saved yet, save it once through your normal checkpoint mechanism. Then take the next step of your task as if this notice were not here. Do not end your turn, postpone work or cut it short because of compaction, do not announce it, and never ask the user to say "continue".
</system-reminder>
```

Where it goes:

- **Only into the outgoing model request.** The plugin edits the copy of the conversation that is about to be sent; the saved conversation is untouched.
- **At the end of the conversation**, as a user-role message (or as an extra part of the last user message), wrapped in `<system-reminder>` tags so the model treats it as a system notice, not as something the user typed.
- **Not in the system prompt**, so the provider's prompt cache stays intact.

## Install

Requires OpenCode V2 (tested on 2.6.4).

**Option 1 — from npm, in `opencode.json`:** add the package name to `plugins`. OpenCode installs it at startup:

```jsonc
{
  "plugins": ["opencode-compaction-reminder"]
}
```

Or: `opencode plugin add opencode-compaction-reminder`.

**Option 2 — from GitHub, in `opencode.json`:** add the repository to `plugins`. OpenCode installs it at startup and checks it for updates:

```jsonc
{
  "plugins": ["github:insign/opencode-compaction-reminder"]
}
```

Or from the command line: `opencode plugin add github:insign/opencode-compaction-reminder`.

**Option 3 — local copy:** clone the folder into a plugins directory that OpenCode loads automatically:

```sh
# for every project (global)
git clone https://github.com/insign/opencode-compaction-reminder ~/.config/opencode/plugins/compaction-reminder

# or for one project only
git clone https://github.com/insign/opencode-compaction-reminder .opencode/plugins/compaction-reminder
```

OpenCode picks it up by itself within seconds; no entry in `opencode.json` is needed. Check that it is active:

```sh
opencode api get /api/plugin | jq '.data[] | select(.id == "compaction-reminder") | .state'
```

## How it works

1. **Threshold:** the same rule OpenCode uses. The window is the model's `limit.input` capped at `limit.context`. The reserve is your `compaction.buffer` (a percentage such as `"10%"` or a token count), or by default 15% with a 16,000-token minimum for windows of 32,000 tokens or more. Threshold = window − reserve.
2. **Size:** the token usage of the last successful response from the same provider, plus an estimate of everything added after it (about 4 characters per token; fixed estimates for images, PDFs, audio and video).
3. **Trigger:** when size ≥ 95% of the threshold, the reminder is added to every request until the next compaction.
4. **Off switch:** if `compaction.auto` is `false`, the plugin does nothing.

It applies to every agent and session, subagents included, so the wording is generic.

## Configuration

The plugin reads `compaction.auto` and `compaction.buffer` from your normal OpenCode config files (global, project, `.opencode/`, `/etc/opencode`, and the `OPENCODE_CONFIG*` variables). Results are cached for 30 seconds.

The trigger point is the `ratio` option (default `0.95`, any value above 0 and up to 1). To change it, pass it in the plugin's `options`, or edit the `0.95` default in `index.ts`.

## Limitations

- OpenCode 2.6.4 gives server plugins no way to read the merged config, so the plugin reads the config files itself. If OpenCode changes its layer order, the plugin may follow a different `buffer` than OpenCode does.
- The size is partly an estimate, so the reminder may arrive slightly early or late, especially for non-Latin text.
- If the measurement fails, the plugin skips the reminder and logs one warning.

## License

[MIT](LICENSE)
