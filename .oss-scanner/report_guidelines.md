# How we would like Session Desktop reports written

## Layout and length

- One root cause per report. Aim for a page, plus the reproducer.
- Use these sections in this order: Summary, Attacker and impact, Root cause, Reproduction, Suggested
  fix.
- Open the Summary with one sentence that says who can do what to whom.

## What every report should state

- The commit that was scanned.
- Which adversary from the threat model is needed, and what they must already have: a Session ID,
  membership of a group, control of a service node, and so on.
- The path from the untrusted input to the faulty code, as file and function names.
- The severity, with the line of the threat model's scale that it rests on.
- A reproducer: a Mocha test that fails before the fix, with the command that runs it, or the message or
  file content that triggers the problem.
- Whether the defect is in the renderer, the main process, the native addon's wrapper or libsession.
- Which operating systems are affected, when it is not all of them.
- What was run and what was only read. If the full path was not exercised, name the step that was
  assumed.

## Style

- Start the title with the area: `attachments: ...`, `receiver: ...`, `updater: ...`.
- Plain Markdown with short paragraphs. Put code, commands and output in fenced blocks.
- State facts plainly. Say so where something is uncertain.
