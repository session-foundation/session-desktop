# How we would like Session Desktop patches made

## Size and scope of a fix

- Fix the root cause and keep the change narrow. No refactoring, renaming or reformatting of code the
  fix does not need.
- If the same mistake occurs at sibling call sites, fix those too, in a shared helper where one fits.
- Do not add or upgrade a dependency unless that is the fix.
- Fix a defect in the native addon or libsession in its own repository (`libsession-util-nodejs`,
  `libsession`) and give that as a separate patch.

## Code style

- Match the file being changed.
- Format with Prettier and check with ESLint, using the configuration in the repository.
- TypeScript, without `any` where a type exists.
- Do not edit `ts/localization/generated/`. Reuse an existing string, or say which new one is needed.
- Write a comment only for what the code cannot show: why this approach is needed, or an ordering or
  lifetime that a later change could break. Do not restate the code or describe the change.
- Write comments in complete sentences that make sense on their own.
- Do not name people in comments, tests or commit messages.

## Tests

- Add a Mocha test under `ts/test/`, using Chai and Sinon as the existing tests do. It should fail without
  the fix.
- Run it with `pnpm test`, after `pnpm build`.

## Branch and commit message

- Against `dev`.
- A conventional-commit subject, such as `fix: check the quoted author before rendering`, without a
  trailing period and at most 72 characters.
- One logical change per commit. Say in a short paragraph what was wrong and what the user-visible effect
  was.
- No attribution trailers.
