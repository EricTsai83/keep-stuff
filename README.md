# KeepStuff

Create with AI. Keep what matters.

KeepStuff aims to turn AI-generated HTML tutorials, diagrams, and prototypes into standalone pages you can share, embed, and revisit.

[System design · 系統設計與待決問題](docs/system-design.md)

## First release goals

- Publish a local HTML file or a directory of web assets with one command.
- Return a stable URL for the latest page and a fixed link to each version until the page is deleted.
- Let readers open a page directly or embed it in another site.
- Let AI agents find and update existing pages through a CLI with JSON output.
- Support deletion from the management UI.

The initial design uses Git for source history and static hosting for published pages. Readers should be able to open a page without a running AI agent or application server.

## License

[MIT](LICENSE)
