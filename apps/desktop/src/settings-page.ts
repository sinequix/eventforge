// The settings window. The page has no script of its own: settings-preload.cts fills it in.
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>EventForge connection</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 24px; background: #080b14; color: #e8ecf6; }
  h1 { font-size: 18px; }
  label { display: block; margin: 14px 0 4px; }
  input[type="url"], input[type="password"] { width: 100%; box-sizing: border-box; padding: 8px; }
  .hint { color: #9aa4bd; margin: 4px 0; }
  .actions { margin-top: 18px; display: flex; gap: 8px; }
  #status { margin-top: 18px; font-weight: 600; }
  #status[data-state="connected"] { color: #6ee7a8; }
  #status:not([data-state="connected"]) { color: #ffb86b; }
</style>
</head>
<body>
<h1>Control plane connection</h1>
<p class="hint" id="source"></p>
<form id="form">
  <label for="url">Control plane URL</label>
  <input id="url" type="url" required spellcheck="false">
  <label for="token">API token</label>
  <input id="token" type="password" autocomplete="off" spellcheck="false">
  <p class="hint" id="token-hint"></p>
  <label><input id="forget" type="checkbox"> Remove the token</label>
  <div class="actions">
    <button id="save" type="submit">Save</button>
    <button id="test" type="button">Test again</button>
  </div>
</form>
<p id="status" role="status"></p>
<p class="hint" id="note"></p>
</body>
</html>`;

export const SETTINGS_PAGE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`;
