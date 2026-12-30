# Design prototype

A clickable mock-up of the new KeepStuff interface, built with shadcn/ui on Base UI. It runs on
sample data and is not part of the product: it is outside the pnpm workspace, and nothing imports it.
Nothing is saved, and an older version or a draft shows the same sample picture as the current one.

```sh
npm install
npm run dev     # edit with live reload
npm run build   # out/index.html, one self-contained file
npm run check   # clicks through the built file, and measures widths and contrast
npm run shots   # saves a picture of every page and state to out/shots
```

Options go after `#`, joined with `&`:

- `theme=light|dark`, otherwise the last choice or the system decides
- `page=settings|public|read`, otherwise the library
- `view=grid` and `item=<id>`, with the IDs from `src/items.json`
- `version=<n>|draft`, for an older version in the library or on the reader's page
- `state=` situations that the sample data does not show. Join several with commas:
  - `empty`: a library without items
  - `loading`, `offline`: any page while it loads, and without a server
  - `fail`: every change is refused because of an outage
  - `conflict`: the first change to an item, or the rebuild, meets a change made elsewhere
  - `long`: public pages with one very long word as title, summary and tag
  - `broken`: the preview cannot be loaded
  - `maintenance`, `behind`, `damaged`, `pending`: notices on every page
  - `stopped`, `cleanup`, `backup`: problems shown in Settings, with a dot in the menu
  - `maintenance,gaps`: a rebuild that finds missing files and a conflict
  - `update`, `withdrawn`: a reader's page with a newer version, and one no longer shared
