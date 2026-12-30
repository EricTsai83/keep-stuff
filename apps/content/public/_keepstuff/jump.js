// Runs before there is a page behind the share link, and leads it to the part that the address names.
// Only the browser knows that part. Later would be too late: a page may look for it just once, when
// it starts, and loading it again would throw away what somebody has typed by then.
if (location.hash) {
  new MutationObserver((_, watch) => {
    const work = /** @type {HTMLIFrameElement | null} */ (document.getElementById("work"));
    if (!work) return;
    watch.disconnect();
    work.src += location.hash;
  }).observe(document, { childList: true, subtree: true });
}
