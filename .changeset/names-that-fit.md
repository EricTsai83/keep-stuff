---
"keepstuff": patch
---

`keepstuff validate`, `save` and `publish` refuse files that many disks cannot hold next to each other, such as `data` and `data/part.json`, and names longer than 255 bytes. Pages with such files could not be downloaded or backed up everywhere.

`keepstuff save` and `publish` say which files have a problem, also without `--json`.
