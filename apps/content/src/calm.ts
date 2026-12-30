/** For a page that is shown next to other things. See `calmly` in thumbnails.js. */
export const CALM_PARAMETER = "calm";

/**
 * Browsers let a page in a frame take the focus from whoever is typing next to it. From outside that
 * can neither be prevented nor given back in every browser. So such a page gets this script, with
 * which it can move the focus as long as it has it, and not take it. `inert` keeps a dialog that
 * opens from doing the same.
 */
const SCRIPT = `<script>{
const guard=(on,name,before)=>{const was=on[name];on[name]=function(...all){
if(document.hasFocus())return was.apply(this,all);return before?.(this,()=>was.apply(this,all))}};
for(const of of[HTMLElement,SVGElement,MathMLElement])guard(of.prototype,"focus");
guard(window,"focus");
for(const name of["show","showModal"])guard(HTMLDialogElement.prototype,name,(dialog,open)=>{
const{inert}=dialog;dialog.inert=true;try{open()}finally{dialog.inert=inert}});
document.currentScript.remove()}</script>`.replaceAll("\n", "");

/** Another one when the script changes. */
export const CALM_TAG = "calm-1";

/** What may come before a page's own elements. Without its first line, a page looks different. */
const START = /^(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>)?/i;
const START_BYTES = 1024;

/** The same page with that script in front of everything of its own. */
export function calm(page: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let start: Uint8Array | null = new Uint8Array();
  const open = (bytes: Uint8Array) => {
    // One byte is one character here, so a position is the same in both.
    const head = Array.from(bytes.subarray(0, START_BYTES), (byte) => String.fromCharCode(byte));
    const at = START.exec(head.join("").replace(/^\u00EF\u00BB\u00BF/, "   "))?.[0].length ?? 0;
    return [bytes.subarray(0, at), new TextEncoder().encode(SCRIPT), bytes.subarray(at)];
  };
  return page.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (!start) return controller.enqueue(chunk);
        const longer: Uint8Array = new Uint8Array(start.length + chunk.length);
        longer.set(start);
        longer.set(chunk, start.length);
        start = longer;
        if (start.length < START_BYTES) return;
        for (const part of open(start)) controller.enqueue(part);
        start = null;
      },
      flush(controller) {
        if (start) for (const part of open(start)) controller.enqueue(part);
      },
    }),
  );
}
