/**
 * Before the path of a page that is shown next to other things, see `calmly` in thumbnails.js. All
 * that the page leads to inside its own folder is there too. "still" is for a picture of it, which
 * nobody can use anyway.
 */
export type Calm = "calm" | "still";

/**
 * Browsers let a page in a frame take the focus from whoever is typing next to it. From outside that
 * can neither be prevented nor given back in every browser. So such a page gets this script, with
 * which it can move the focus as long as it has it or somebody presses something in it, and not take
 * it. Nothing `inert` can get the focus, so everything is, for as long as a call lasts that would
 * move it. A dialog has to be that itself. A picture stays that way. While the focus goes, Firefox
 * still says that the page has it, so whoever wants it back then has to wait a moment. Not after the
 * page's own `blur()`, which leads nowhere else.
 *
 * It also tells the page around it about a press, which may leave the focus out there. Then nothing
 * else would show that somebody is working in it. A finger may only scroll past. The browser then
 * takes over, and something around the finger scrolls: in here, which it tells too, or around the
 * page. If nothing does, something else has interrupted a drawing. The first finger speaks for all,
 * but it may be out there.
 *
 * All frames share one history with the page around them. Where a page goes by itself must not become
 * a step in there, or "back" would only undo that. So as long as nobody uses it, it replaces the step
 * it is on.
 *
 * Not covered: frames inside the page, a page that sets its own `location` once it has loaded, and
 * unless it is a picture, one that goes to the name of a field in itself or in another one of its
 * files. Nothing can get in between there.
 */
const script = (mode: Calm) =>
  `<script>{
const still=()=>{const root=document.documentElement;if(root)root.inert=true};
${mode === "still" ? "still();new MutationObserver(still).observe(document,{childList:true});" : ""}
let pressed=-1e3,first=false,taken;
const tell=what=>top!==window&&top.postMessage("keepstuff:"+what,"*");
for(const type of["pointerdown","mousedown","pointerup","mouseup","touchend","click"])
addEventListener(type,event=>{if(!event.isTrusted)return;pressed=performance.now();
if(type==="pointerdown"&&(event.isPrimary||!first)){taken?.abort();tell("pressed")}
if(event.isPrimary)first=type==="pointerdown"||first&&type!=="pointerup"},true);
addEventListener("pointercancel",event=>{if(!event.isTrusted||!event.isPrimary)return;first=false;tell("taken");
const mine=taken=new AbortController;setTimeout(()=>mine.abort(),500);
for(const one of event.composedPath())one.addEventListener("scroll",()=>{mine.abort();tell("passed")},
{passive:true,signal:mine.signal})},true);
const isFirefox="mozInnerScreenX"in window;let leaving=false,byPage=false;
addEventListener("blur",event=>{if(event.target===window)pressed=-1e3;
else if(isFirefox&&!byPage&&!event.relatedTarget){leaving=true;setTimeout(()=>leaving=false)}},true);
const may=()=>document.hasFocus()||performance.now()-pressed<1000;
const guard=(on,names,part)=>{for(const name of names){const was=on.prototype[name];
if(was)on.prototype[name]=function(...all){
if(may()||part&&!(this.closest?.(part)&&(all[0]?.type??"click")==="click"))return was.apply(this,all);
const quiet=[document.documentElement,...document.querySelectorAll("dialog"),this]
.filter(one=>one instanceof HTMLElement).map(one=>[one,one.inert]);
for(const[one]of quiet)one.inert=true;
try{return was.apply(this,all)}finally{for(const[one,before]of quiet)one.inert=before}}}};
for(const one of[HTMLElement,SVGElement,MathMLElement])one.prototype.focus=(was=>function(...all){
const act=()=>{if(may())was.apply(this,all)};
if(leaving)setTimeout(act);else act()})(one.prototype.focus);
for(const one of[HTMLElement,SVGElement,MathMLElement])one.prototype.blur=(was=>function(){
byPage=true;try{was.call(this)}finally{byPage=false}})(one.prototype.blur);
guard(HTMLElement,["showPopover","togglePopover"]);
const active="label,form,a,area,[popovertarget],[commandfor]";
guard(HTMLElement,["click"],active);guard(EventTarget,["dispatchEvent"],active);
guard(HTMLDialogElement,["show","showModal"]);
guard(HTMLFormElement,["reportValidity","requestSubmit"]);
for(const one of[HTMLInputElement,HTMLTextAreaElement,HTMLSelectElement,HTMLButtonElement,
HTMLFieldSetElement,HTMLOutputElement,HTMLObjectElement,window.ElementInternals])if(one)guard(one,["select","reportValidity"]);
for(const name of["focus","find"]){const was=window[name];
if(was)window[name]=(...all)=>may()&&was.apply(window,all)}
History.prototype.pushState=(was=>function(...all){
return(may()?was:History.prototype.replaceState).apply(this,all)})(History.prototype.pushState);
addEventListener("click",event=>{if(may()||event.defaultPrevented)return;
const link=event.composedPath().find(one=>one instanceof HTMLAnchorElement||one instanceof HTMLAreaElement);
if(!link?.href||link.download||!["","_self"].includes(link.target))return;
event.preventDefault();location.replace(link.href)});
document.currentScript.remove()}</script>`.replaceAll("\n", "");

/** Another one when the script or its place changes. */
export const CALM_TAG = "calm-7";

const BETWEEN = String.raw`(?:[\t\n\f\r ]|<\?[^>]*>|<!--(?:-?>|[\s\S]*?--!?>))*`;
const tag = (name: string) => String.raw`(?:<${name}(?:[\s/](?:"[^"]*"|'[^']*'|[^"'>])*)?>)?`;
/**
 * What may come before the first element in a page's head. A script in front of any of that would
 * change the page: how it is laid out, or the attributes that its own `<head>` has.
 */
const START = new RegExp(
  `^(?:\xEF\xBB\xBF)?${BETWEEN}(?:<!doctype[^>]*>)?${BETWEEN}${tag("html")}${BETWEEN}${tag("head")}${BETWEEN}`,
  "i",
);
/** More of the same that has no end yet, or that is too odd to tell. */
const UNSURE = /^(?:[\s\S]{0,5}$|<[!?]|<(?:html|head)(?:[\s/>]|$))/i;
const UTF_16 = /^(?:\xFF\xFE|\xFE\xFF)/;
const START_BYTES = 16 * 1024;

/** Where the script can go without changing anything else, or null. Then the page is left alone. */
function placeIn(bytes: Uint8Array): number | null {
  // One byte is one character here, so a position is the same in both.
  const head = Array.from(bytes.subarray(0, START_BYTES), (byte) => String.fromCharCode(byte));
  const text = head.join("");
  const at = START.exec(text)?.[0].length ?? 0;
  return UTF_16.test(text) || UNSURE.test(text.slice(at)) ? null : at;
}

/** The same page with that script in front of everything of its own. */
export function calm(page: ReadableStream<Uint8Array>, mode: Calm): ReadableStream<Uint8Array> {
  let start: Uint8Array | null = new Uint8Array();
  const open = (bytes: Uint8Array) => {
    const at = placeIn(bytes);
    if (at === null) return [bytes];
    return [bytes.subarray(0, at), new TextEncoder().encode(script(mode)), bytes.subarray(at)];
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
