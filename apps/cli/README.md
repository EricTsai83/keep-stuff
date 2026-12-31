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

The first time, it also asks whether they should use KeepStuff whenever you want a page or a link, in place of artifacts or Sites. It shows the text and the files that it would go into, `CLAUDE.md` or `AGENTS.md`, and changes nothing without a yes. Change your answer at any time:

```sh
keepstuff skill default                # asks
keepstuff skill default --use never    # removes the text again
```

To remove KeepStuff from your computer, do it in this order, because npm does not know about the skill and the text. Your pages stay online, and your login stays on the computer:

```sh
keepstuff skill uninstall
npm uninstall --global keepstuff
```

`keepstuff --help` lists all commands. Add `--json` for output that scripts can read.

[Changes](https://github.com/EricTsai83/keepstuff/blob/main/apps/cli/CHANGELOG.md) · [MIT](https://github.com/EricTsai83/keepstuff/blob/main/LICENSE)
