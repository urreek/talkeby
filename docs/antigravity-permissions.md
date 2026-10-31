# Antigravity tool permission failures

A Gemini model selected under **Google Antigravity CLI** runs through `agy`. It is
separate from Talkeby's **Gemini CLI** provider.

Talkeby passes `--dangerously-skip-permissions` to each Antigravity run, approving
all tool calls, including shell commands and file writes, without prompting. This
applies only to the launched process; it does not modify Antigravity's settings.
Plan mode still passes `--mode plan`. Talkeby's own job approval remains controlled
by its execution mode: select **Auto** to start jobs without the job approval step.

Antigravity headless mode cannot display interactive tool approval prompts. Without
the automatic approval flag (for example, on an older worker), a tool
requiring review may be denied even when the CLI returns `SUCCESS` with no response.
Talkeby reports detected permission denials as failed jobs and retains the native
conversation ID, including when no assistant text was produced.

To review a blocked run:

1. On the Talkeby host, open a terminal in the affected project directory.
2. Run `agy --conversation <id>` using the ID shown in the job error.
3. Inspect the history and completed actions before continuing. Review any new tool
   approval request in that interactive session.
4. Update and restart the Talkeby worker so future runs include the automatic
   approval flag. Inspect host or CLI policy if a tool remains blocked.

Talkeby does not retry blocked actions automatically. Existing historical errors
remain unchanged; restart the worker to
use updated handling for new runs. Older failed jobs may lack a saved session ID;
inspect the matching conversation in `agy` rather than guessing the latest session.

See the official [headless protocol and permission documentation](https://antigravity.google/docs/cli/headless/).
