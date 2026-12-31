---
"keepstuff": patch
---

`keepstuff validate`, `save` and `publish` refuse a file whose name is longer than 255 bytes, or that has the same name as a folder, with `UNWRITABLE_PATH`. Pages with such files could not be downloaded or backed up everywhere.
