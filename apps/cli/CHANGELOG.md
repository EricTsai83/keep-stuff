# keepstuff

## 0.4.1

### Patch Changes

- 616073c: The skill knows which page is meant by a link from the website, which now looks like `/library/<id>`.
- a12be58: If KeepStuff is the default of your agents, asking for an “artifact” now makes a page in KeepStuff too. Say “Claude artifact” for one of Claude’s own. Run `keepstuff skill default` once to update the text in your `CLAUDE.md` or `AGENTS.md`.

## 0.4.0

### Minor Changes

- 987950f: `keepstuff skill install` now asks once whether Claude Code and Codex should use KeepStuff whenever you want a page or a link, in place of artifacts or Sites. It shows what it would add to `CLAUDE.md` or `AGENTS.md`, and changes nothing without a yes. `keepstuff skill default` changes your answer later.
- ba8bbdf: `keepstuff skill uninstall` removes the skill, and what the CLI added to `CLAUDE.md` or `AGENTS.md`. It shows what goes and asks first, unless you pass `--yes`. Your pages and your login stay.

## 0.3.2

### Patch Changes

- c1e1b76: The skill tells agents what really happens to links when you stop sharing a page: sharing it by link again makes a new link, but making it public again brings its old public address back.

## 0.3.1

### Patch Changes

- 81693af: The skill tells agents that you can rename a tag on all pages, or merge two tags, on the website, so they no longer publish every page again to do so.
- a7bc272: The skill explains what an agent should do on a KeepStuff that somebody only tries for a day, where pages cannot be shared. `keepstuff publish` calls the address of a private page the place to open it, as sharing is not always possible there.

## 0.3.0

### Minor Changes

- efab029: `keepstuff export` also saves tags that you changed without publishing a new version, and `keepstuff import` restores them. `keepstuff save` and `publish` leave the tags of a published page as they are now, unless you pass `--tag`.

### Patch Changes

- f4fdabf: `keepstuff preview` now serves the page below an address that is new and impossible to guess each time, so that other websites open in the browser cannot read it. Use the address that it prints, also with `--port`.
  
  `keepstuff export` no longer writes through links that somebody left in the backup folder. It refuses a backup whose `items` folder, or a folder in it, is a link.
  
  Control characters in pages, file names and answers of the server are shown as `\u001b` instead of being sent to the terminal.
  
  Titles, summaries and paths that contain half of an emoji are refused, because a version with one could stop the database from being rebuilt.
- 726cd42: `keepstuff validate`, `save` and `publish` refuse files that many disks cannot hold next to each other, such as `data` and `data/part.json`, and names longer than 255 bytes. Pages with such files could not be downloaded or backed up everywhere.
  
  `keepstuff save` and `publish` say which files have a problem, also without `--json`.

## 0.2.2

### Patch Changes

- 74a1f06: The skill now tells agents to use the tags that your library already has, instead of making up new ones for each page. It also says which title, summary and tags a page keeps when it is changed. Run `keepstuff skill install` to get it.

## 0.2.1

### Patch Changes

- 022c6a8: The agent skill now says how to find the page you mean. Agents name it before they change it, ask if several fit, and no longer publish a new page because they found none. Run `keepstuff skill install` to get it.

## 0.2.0

### Minor Changes

- d5bb7af: Install and update the CLI from npm. `keepstuff --version` now tells releases and local builds apart.
