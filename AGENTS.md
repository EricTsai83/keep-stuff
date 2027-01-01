# Working on KeepStuff

`pnpm check` runs lint, types and tests. Run it before you hand over a change.

`pnpm test:e2e` runs the browser tests. Every run finds ports of its own, so other checkouts can run theirs at the same time, but only one can run in each checkout. If tests run out of time while the computer is busy, run those again alone before you look for a mistake, with `pnpm exec playwright test --last-failed --workers=1` in `e2e`. On a Mac, clicks in WebKit miss while the screen is off, so every run turns it on and keeps it on. With a closed lid and no other screen that is not possible, and the report says so. If they fail again, the computer is not the reason. Never call a failure that without this.

If the library looks different after your change, run `pnpm --filter @keepstuff/e2e pictures` and look at both pictures. It takes those in the README again.

## Website, API and CLI

People reach every feature in two ways: the website (`apps/web`) and the CLI, which agents use by following `skills/keepstuff/SKILL.md`. When you add or change a feature, look at all three, and say in the pull request if one stays behind on purpose.

The API is defined once, in `packages/core/src/api.ts`. It is deployed before the website, so what you change there has to work with the previous website too. The same goes for `packages/core/src/public-documents.ts`, which says what the website gets from `apps/content`.

## Changesets

The website is deployed from `main`, but people get the CLI from npm. A change to the CLI reaches them only if a changeset announces it, so add one in the same pull request.

The CLI is more than `apps/cli`. It also contains the skill in `skills/keepstuff` and the parts of `packages/core` that it uses. To find out whether your change needs a changeset, commit it and run:

```sh
node scripts/check-changeset.ts origin/main
```

If it does, write `.changeset/<two-or-three-words>.md` yourself, because `pnpm changeset` asks questions:

```md
---
"keepstuff": patch
---

`keepstuff list` no longer stops at 100 pages.
```

- Say in one or two sentences what is different for someone who uses the CLI, not how it was done.
- `patch` fixes something and `minor` adds something. Before `1.0`, `minor` is also for what breaks a command or its JSON output. Ask the user before you break anything, and never choose `major` yourself.
- Write one for each change that users notice, not one for each commit. If the pull request already has one, update it.
- If users would not notice the change, run `pnpm changeset --empty` instead.
- Never change the version or `CHANGELOG.md` by hand, and never publish or merge the "Release the CLI" pull request unless the user asks.

Older CLIs keep using `/api/v1`. Read [與舊版相容](docs/releasing.md#與舊版相容) before you change it.
