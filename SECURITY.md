# Security

## Reporting a problem

Please report security problems privately, not in a public issue: use **Report a vulnerability** on the repository’s Security tab (GitHub private vulnerability reporting). Say what you found, how to reproduce it, and what it lets someone do. You’ll get a reply within a week, and a fix or a plan soon after. Please give a reasonable time to fix it before you publish anything.

## In scope

- The collector Worker (`collector/`) and its snippet (`/w.js`): it is public by design.
- The console Worker (`console/`): anything that reads stats, settings or Ask without passing Cloudflare Access and the Worker’s own token check.
- Setup (`scripts/`): anything that leaks your Cloudflare credentials, touches the wrong account, or changes resources Waggle didn’t make.
- Privacy promises in [PRIVACY.md](PRIVACY.md) that the code doesn’t keep.

## Local files

Setup writes `.waggle-state.json`, `.waggle-setup.jsonl`, `.waggle-answers.jsonl`, `.waggle-page.json`, `.waggle-account.jsonc` and, while it runs, `.waggle-lock` in the Waggle folder. None holds a Cloudflare credential; the page file holds the local setup page's one-time address. On macOS and Linux they're created owner-only (0600). Windows has no such file modes: they take the folder's permissions.

## Out of scope

- Cloudflare itself (Access, Workers, KV, Analytics Engine): report those to Cloudflare.
- Requests to the public collector using up Worker requests: known and documented in the README (Limits).
- Fake page views sent to the collector by hand: any client-side counter can be fed made-up visits.
- The collector answering `npm run verify`'s probe (a beacon with `"probe": 1`) with whether a host is one of your sites: anyone can already see the line on your sites; the probe stores nothing.

## Supported versions

Only the latest release on the main branch gets fixes. `npm run update` brings an install up to date.
