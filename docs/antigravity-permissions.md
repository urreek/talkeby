# Antigravity tool permission failures

A Gemini model selected under **Google Antigravity CLI** runs through `agy`, using
Antigravity's tool permission rules. It is separate from Talkeby's **Gemini CLI**
provider. Switching Gemini model variants does not change these permission rules.

Antigravity headless mode cannot display interactive tool approval prompts. A tool
requiring review may be denied even when the CLI returns `SUCCESS` with no response.
Talkeby reports detected permission denials as failed jobs and retains the native
conversation ID, including when no assistant text was produced.

To review a blocked run:

1. On the Talkeby host, open a terminal in the affected project directory.
2. Run `agy --conversation <id>` using the ID shown in the job error.
3. Inspect the history and completed actions before continuing. Review any new tool
   approval request in that interactive session.
4. To run future jobs headlessly, configure only the scoped `permissions.allow`
   rules needed for the project in Antigravity. Talkeby job approval does not grant
   Antigravity tool permissions.

Talkeby never adds `--dangerously-skip-permissions` or retries blocked actions
automatically. Existing historical errors remain unchanged; restart the worker to
use updated handling for new runs. Older failed jobs may lack a saved session ID;
inspect the matching conversation in `agy` rather than guessing the latest session.

See the official [headless protocol and permission documentation](https://antigravity.google/docs/cli/headless/).
