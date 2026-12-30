// On the page that says something cannot be opened right now, or not any more. From outside that
// looks like the page itself, so whoever shows it is told to ask again. See thumbnails.js.
parent.postMessage("keepstuff:later", "*");
