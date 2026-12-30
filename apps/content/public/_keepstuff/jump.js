// Puts the page behind the share link in its place, right where this script stands, and leads it to
// the part that the address names, which only the browser knows. It must not happen later: a page may
// look for that part just once, when it starts. Loading it again would throw away what somebody has
// typed by then, and in Safari may need another press on "back".
{
  const { previousElementSibling } = /** @type {HTMLScriptElement} */ (document.currentScript);
  const template = /** @type {HTMLTemplateElement} */ (previousElementSibling);
  const work = /** @type {HTMLIFrameElement} */ (template.content.firstElementChild);
  work.src += location.hash;
  template.replaceWith(work);
}
