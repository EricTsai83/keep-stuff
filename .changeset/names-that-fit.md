---
"keepstuff": patch
---

`keepstuff validate`, `save` and `publish` refuse files that many disks cannot hold next to each other, or whose name is longer than 255 bytes, with `UNWRITABLE_PATH`. Pages with such files could not be downloaded or backed up everywhere.

`keepstuff save` and `publish` say which files have a problem, also without `--json`.
