// Where analytics must not run. Shared by the browser bundle, the Worker, the
// Vite config and the prerender step, so it stays plain JavaScript.

export function isLoopbackHost(hostname) {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(\.\d{1,3}){3}$/.test(hostname)
  );
}

// The Ahrefs crawler needs its tag in the static head of index.html, so pages
// that must not run it have the tag removed instead.
export function removeAhrefsTag(html) {
  const tag =
    /[ \t]*<script\b[^>]*\bsrc="https:\/\/analytics\.ahrefs\.com\/[^"]*"[^>]*>\s*<\/script>\r?\n?/g;
  // Repeated until nothing changes, so removing one match cannot leave another behind.
  let previous;
  do {
    previous = html;
    html = html.replace(tag, "");
  } while (html !== previous);
  return html;
}
