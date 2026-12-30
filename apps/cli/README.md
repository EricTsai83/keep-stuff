# keepstuff

The command line for [KeepStuff](https://github.com/EricTsai83/keepstuff), which turns AI-made HTML tutorials, diagrams and prototypes into pages you can share, embed and revisit. KeepStuff runs on your own Cloudflare account, so [set it up](https://github.com/EricTsai83/keepstuff#run-your-own) first.

You need Node.js 22.19 or later.

```sh
npm install --global keepstuff
keepstuff login --url https://keepstuff.example.com
keepstuff publish ./page.html
```

If Vite+ manages your Node.js, install with `vp install --global keepstuff` instead. What npm installs would not be on your `PATH`.

Create the token that `login` asks for under Settings in your KeepStuff.

Teach Claude Code and Codex to use it. Run this again after every update:

```sh
keepstuff skill install
```

`keepstuff --help` lists all commands. Add `--json` for output that scripts can read.

[Changes](https://github.com/EricTsai83/keepstuff/blob/main/apps/cli/CHANGELOG.md) · [MIT](https://github.com/EricTsai83/keepstuff/blob/main/LICENSE)
