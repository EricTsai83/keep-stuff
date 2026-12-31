import contrast from "../wall/contrast.webp";
import grid from "../wall/grid.webp";
import kana from "../wall/kana.webp";
import room from "../wall/room.webp";
import search from "../wall/search.webp";
import tcp from "../wall/tcp.webp";
import waterfall from "../wall/waterfall.webp";

/** By column. The same page never has itself as a neighbour. */
const WALL = [
  [room, grid, kana, tcp],
  [tcp, contrast, waterfall, room],
  [kana, search, grid, contrast],
  [waterfall, room, tcp, search],
];

/**
 * Only to look at: what such pages can be, in pictures that are part of the website. It lies behind
 * the words, or `beside` them where there is room. See .wall in styles.css.
 */
export const Wall = ({ beside = false }: { beside?: boolean }) => (
  <div className="wall" data-beside={beside || undefined} aria-hidden="true">
    <div>
      {WALL.map((column) => (
        <div key={column.join()}>
          {column.map((picture) => (
            <img key={picture} src={picture} alt="" width={960} height={707} decoding="async" />
          ))}
        </div>
      ))}
    </div>
  </div>
);
