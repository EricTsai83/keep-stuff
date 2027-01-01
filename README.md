# KeepStuff

Good AI answers deserve a link.

KeepStuff is an open-source alternative to Claude Artifacts, for any AI agent. It turns AI-made HTML tutorials, diagrams and prototypes into standalone pages you can share, embed and revisit. It runs on your own Cloudflare account.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/library-dark.png">
  <img src="docs/images/library-light.png" alt="The KeepStuff library: tags above a grid of saved pages, with a preview, the sharing setting and the version of the selected one">
</picture>

*The library, with sample pages. Each thumbnail is a picture of the page. The panel on the right previews the selected page and shows who can view it and which version it is.*

- Publish an HTML file or a folder of web assets with one command.
- Share one link that always shows the latest version. Readers with the page open are told when a new one appears.
- Link to or embed a fixed version that never changes. Your library shows when each one was published.
- New pages are visible only to you. Share them by link, or make them public. When you stop sharing, every link and embed stops working. Sharing by link again makes a new link, while a page made public again returns to its old public address.
- Preview, share, restore and delete pages in a web UI that works on a phone.
- Let AI agents save drafts, and find and update your pages from any conversation, through a CLI with JSON output.
- Export everything as plain files. Import restores pages privately. Review them before sharing again.

Pages must be self-contained: no CDNs, remote images or API calls, and no browser storage. `keepstuff validate` lists what to fix.

## Try it locally

You need Node.js 22.19 or later and pnpm. No Cloudflare account is needed.

```sh
pnpm install
pnpm dev
```

Your dashboard is at <http://localhost:8788/dashboard>. Create a token under Settings, then publish an HTML file of your own from a second terminal:

```sh
pnpm --filter keepstuff build
apps/cli/dist/keepstuff.js login --url http://localhost:8788
apps/cli/dist/keepstuff.js publish ./page.html
```

The page is private at first. Open the address that the command prints to look at it and share it.

To run the CLI as `keepstuff`, as in the rest of this page, run `pnpm cli:install`. It installs what you have checked out.

`login` replaces the KeepStuff that the CLI was connected to. To go back, run it again with the other address.

## Change a page later

Pages are kept in KeepStuff, not in the conversation that made them. Any agent that can run the CLI can pick one up again. `keepstuff skill install` teaches Claude Code and Codex [how](skills/keepstuff/SKILL.md), and asks whether they should use KeepStuff even when you do not name it. Then describe the page, or paste its link to be exact:

> Find the page about font loading in KeepStuff and add a slow connection.

The agent looks it up, downloads it, edits it and publishes a new version. The share link stays the same. There is no editor in the web UI.

## Run your own

See [Deployment, backup and restore](docs/operations.md) (in Chinese) for the services you need, the setup, and how to back up and restore. The CLI is on npm: `npm install --global keepstuff`.

The `env.production` settings in the `wrangler.jsonc` of `apps/content`, `apps/api` and `apps/web` belong to the author's site. Replace the host names and the database ID with your own before you deploy. `pnpm release` does not notice if you forget.

## How it is built

Three Cloudflare Workers, split by what they may do. One shows the website, built with TanStack Start, and has no data of its own. One is the API, and the only one that writes to the D1 database and the R2 bucket. One only reads, and serves everything for readers.

One host name is KeepStuff itself: the management UI, the API and the share links. Author-made pages live on a second one.

| Path             | What it does                                                                     |
| ---------------- | -------------------------------------------------------------------------------- |
| `packages/core`  | Rules both sides agree on: input schemas, limits, IDs, fingerprints, page policy |
| `packages/store` | All database and bucket access: versions, sharing, deletion, journal, rebuild    |
| `packages/theme` | What every page looks like: colours, typefaces, logo                              |
| `apps/web`       | The website: the management UI, share pages and the public list                  |
| `apps/api`       | The API for the website and the CLI, and scheduled work                          |
| `apps/content`   | Read-only Worker for author-made pages, and for what readers may know, as JSON   |
| `apps/cli`       | The `keepstuff` command, [released on npm](docs/releasing.md)                    |
| `e2e`            | Browser tests in Chromium and WebKit                                             |

[System design](docs/system-design.md) (in Chinese) explains the decisions behind it.

```sh
pnpm check      # Lint, types and tests
pnpm test:e2e   # Browser tests. Needs: pnpm --filter @keepstuff/e2e exec playwright install chromium webkit
```

## License

[MIT](LICENSE)
