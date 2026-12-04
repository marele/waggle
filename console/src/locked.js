// The page anyone sees when the console is closed: what's missing and how to fix it, never data.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const TEXT = {
  setup: ["Waggle is locked", "Setup isn’t finished yet, so nobody can see your stats. In your waggle folder, run the setup again to finish it:", "npm run setup"],
  default: ["Sign in to see your stats", "This console only opens through Cloudflare Access, and this request didn’t carry a valid sign-in. Reload to sign in again. If it keeps happening, re-run the setup to repair the Access app:", "npm run setup"],
};

export function lockedPage(why) {
  const [h, p, cmd] = TEXT[why] || TEXT.default;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Waggle · locked</title><link rel="stylesheet" href="/app.css"></head>
<body class="locked"><main class="lockbox"><h1>${esc(h)}</h1><p>${esc(p)}</p><pre><code>${esc(cmd)}</code></pre><p class="note">Reason: ${esc(why || "unknown")}</p></main></body></html>`;
}
