---
"keepstuff": patch
---

`keepstuff preview` now serves the page below an address that is new and impossible to guess each time, so that other websites open in the browser cannot read it. Use the address that it prints, also with `--port`.

`keepstuff export` no longer writes through links that somebody left in the backup folder. It refuses a backup whose `items` folder, or a folder in it, is a link.

Control characters in pages, file names and answers of the server are shown as `\u001b` instead of being sent to the terminal.

Titles, summaries, tags and paths that contain half of an emoji are refused, because a version with one could stop the database from being rebuilt.
