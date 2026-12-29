# Design prototype

A clickable mock-up of the new KeepStuff interface, built with shadcn/ui on Base UI. It runs on
sample data and is not part of the product: it is outside the pnpm workspace, and nothing imports it.

```sh
npm install
npm run dev     # edit with live reload
npm run build   # out/index.html, one self-contained file
npm run check   # clicks through the built file, measures contrast, saves out/shots
```

Options go after `#`: `full`, `theme=light|dark`, `view=list|grid`, `item=0…8`.
