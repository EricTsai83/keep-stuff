// Puts the page behind the share link in its place, and leads it to the part that the address names,
// which only the browser knows. It must not happen later: a page may look for that part just once,
// when it starts. Loading it again would throw away what somebody has typed by then, and in Safari
// may need another press on "back".
//
// It stands before the style sheets, as a script after them would wait for them. If it does not
// arrive, share.js does the same.
document.addEventListener(
  "readystatechange",
  () => {
    const template = /** @type {HTMLTemplateElement} */ (document.querySelector("template"));
    const work = /** @type {HTMLIFrameElement} */ (template.content.firstElementChild);
    work.src += location.hash;
    template.replaceWith(work);
  },
  { once: true },
);
