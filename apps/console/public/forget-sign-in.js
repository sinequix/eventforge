/* global window */
// The console keeps its request token in this tab's session storage, so a reload
// does not sign the user out. Public pages share that storage and run third-party
// analytics, so they drop the token first. index.html loads this before any other
// script, and it must stay a blocking one. The key is the one in SignInPage.tsx.
(function () {
  function forget() {
    if (/^\/console(\/|$)/.test(window.location.pathname)) return;
    try {
      window.sessionStorage.removeItem("eventforge.request-token");
    } catch {
      // Without storage there is nothing to drop.
    }
  }
  forget();
  // A page restored by the Back button does not run its scripts again.
  window.addEventListener("pageshow", forget);
})();
