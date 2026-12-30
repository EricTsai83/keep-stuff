# KeepStuff

Create with AI. Keep what matters.

KeepStuff turns AI-made HTML tutorials, diagrams and prototypes into standalone pages you can share, embed and revisit. It runs on your own Cloudflare account.

- Publish an HTML file or a folder of web assets with one command.
- Share one link that always shows the latest version. Readers with the page open are told when a new one appears.
- Link to or embed a fixed version that never changes. Every version shows when it was published.
- New pages are visible only to you. Share them by link, or make them public. Stopping sharing revokes the link key. Making a page public again reopens its public URL.
- Save private drafts, restore old versions and delete pages from a web UI that works on a phone.
- Let AI agents find and update your pages through a CLI with JSON output.
- Export everything as plain files. Import restores pages privately. Review them before sharing again.

## Try it locally

You need Node.js 22.18 or later and pnpm. No Cloudflare account is needed.

```sh
pnpm install
pnpm dev
```

KeepStuff is at <http://localhost:8788>. Create a token under Settings, then:

```sh
pnpm --filter @keepstuff/cli build
apps/cli/dist/keepstuff.js login --url http://localhost:8788
apps/cli/dist/keepstuff.js publish ./page.html
```

## Run your own

See [部署、備份與還原](docs/operations.md) for the services you need, the setup, and how to back up and restore. `keepstuff skill install` teaches [an AI agent](skills/keepstuff/SKILL.md) to use the CLI.

## How it is built

Two Cloudflare Workers share a D1 database and an R2 bucket. One host name serves KeepStuff itself: the management UI, the API and the share links. Author-made pages live on a second host name and come from a Worker that cannot write.

| Path             | What it does                                                                     |
| ---------------- | -------------------------------------------------------------------------------- |
| `packages/core`  | Rules both sides agree on: input schemas, limits, IDs, fingerprints, page policy |
| `packages/store` | All database and bucket access: versions, sharing, deletion, journal, rebuild    |
| `apps/content`   | Read-only Worker for share pages, the public list and author-made pages          |
| `apps/manage`    | API, management UI and scheduled work                                            |
| `apps/cli`       | The `keepstuff` command                                                          |
| `e2e`            | Browser tests in Chromium, Firefox and WebKit                                    |

[系統設計](docs/system-design.md) explains the decisions behind it.

```sh
pnpm check      # Lint, types and tests
pnpm test:e2e   # Browser tests. Needs: pnpm --filter @keepstuff/e2e exec playwright install
```

## License

[MIT](LICENSE)
