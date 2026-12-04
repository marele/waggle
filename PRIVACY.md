# Privacy

Waggle runs inside your own Cloudflare account. Nothing goes to the project or its author. You can choose to share stats with your agent through MCP.

## What the snippet sends

One small request per page view to your collector Worker: the page’s host and path (or the route template the site gives, below), the referring site’s host (never its full address), the navigation type (link, reload, back), `utm_source` if the address has one, and whether the device has a touch screen (so an iPad asking for desktop sites counts as a tablet). The request carries no `Referer` header and no cookies.

When the browser hides the referrer on a move within the site, the snippet asks the browser’s Navigation API (where there is one) whether the previous page was on the same site, and then sends the site’s own host as the referrer. Nothing is stored for it: the snippet keeps no cookie and nothing in browser storage, except the opt-out below, which you set yourself.

## What is stored

Per page view, in Cloudflare Analytics Engine:

- site, page path, referring host, `utm_source`
- the calendar day it was counted on (so people stay counted per day if you change the timezone later)
- country (from Cloudflare’s edge, not stored as an IP)
- device type (desktop, mobile, tablet) and browser family
- whether it was a visit (arrived from elsewhere) or a move within the site
- a daily people hash (below), and the time

Your site can also send named events. Undated browser events carry the same page and device fields and daily hash as page views. Keyed server events can add an amount and currency. If your site sends a start date for an event, Waggle stores the site, event name, receipt time, start day, age in days, and any amount and currency. Those rows carry no path, referrer, people hash, country, device or browser. Funnels use start days for group estimates. Avoid personal information in event names and paths.

For live funnel edits, the signed-in console tab receives a bounded set of same-day activity rows with temporary group numbers. The tab keeps them in memory. Raw people hashes stay in Cloudflare.

No cookies, no local IDs, no visitor IP addresses, no full user agents.

## Paths: what’s collapsed, and how to keep a route out

Before a path is stored, each part of it is decoded and checked for things that look like tokens: UUIDs, long hex strings (16+), numbers of 7 or more digits, short codes that mix letters and digits (`a8Kz2Q`, `x7k2p9`), long strings of random case, JWT-like dotted strings and email addresses. Those parts become `*`. Readable names stay whatever their case, script or length (`/wiki/History_of_the_United_States`, `/о-нас`, `/posts/2026-11-30-What-We-Learned.html`).

This is a heuristic. It can’t know that `/invite/sunflower` or `/customers/acme-corp` is private. For routes like those, have the page send a template instead of its address, and the real path never leaves the browser:

```html
<script defer referrerpolicy="no-referrer" data-waggle-path="/invite/:code" src="https://…/w.js"></script>
```

or `data-waggle-path="/invite/:code"` on that page’s `<html>`, or `<script>window.waggle = { path: "/invite/:code" }</script>` before the line. The value must start with `/`.

## How people are counted

A person counts once a day per site. The hash is SHA-256 of a random daily salt, the IP, the user agent and the site, cut to 96 bits. The salt lives in your KV store for about 49 hours and is then deleted, so the hash can’t be recomputed, reversed or linked across days or sites. Each day’s salt is made once, by the collector’s hourly job (and by setup for the first two days), never on a visitor’s request. If it isn’t there yet, the view still counts without a hash and the console marks that day’s people as “about”.

## Floods

To stop one network flooding one site, the collector hands the visitor’s IP address and the site to Cloudflare’s own rate limiter (a Workers Rate Limiting binding, counted per Cloudflare location). It is used only for that check and never stored by Waggle; a network sending far more than any person could has its views dropped for a minute.

## Your own visits

Opening the console adds a keyed hash of the IP it’s opened from (HMAC-SHA-256 with a secret made at install; IPv6 by /64) to a short list in your KV store (up to 20 networks), kept for 7 days after you last open it there. It takes up to about six minutes to start working. Views from that network are left out of your numbers. The collector keeps a bare marker (the site and time, with no path, source or device) so the waiting screen can show that your visit arrived. The hash can’t be turned back into an IP without the secret. Everyone else on that network is left out too, so Settings lists how many networks are marked (by a short id, never the address) and can forget all but the one you’re on. A network reached through a shared relay (iCloud Private Relay, Cloudflare WARP) is never marked. Switch it off in Settings.

For a single browser instead, open any page of a site with `?waggle-ignore=1`. That stores `waggle-ignore` in the site’s localStorage on that browser, and the snippet then sends nothing. `?waggle-ignore=0` shows a small note with a **Count me again** button; nothing changes until you click it, so a link someone sends you can’t switch counting back on. Browser storage is per address, so `www.example.com` and `shop.example.com` each need their own. `localhost`, `.local` and IP addresses never count.

## Ask (off unless you switch it on)

When you switch Ask on in Settings and ask a question, the question, your last few questions and answers in that chat, and the numbers on your screen (totals, top pages, sources, countries, devices, latest page views) go to Workers AI in your own Cloudflare account. If the question names one of your sites, a referring site or a page, the console Worker adds the matching page views from the last 30 days and their daily totals; page paths and sources are reduced to plain characters first. Nothing leaves Cloudflare and nothing is sent to Waggle or anyone else. The chat itself is kept only in that browser tab (session storage) and gone when the tab closes; your settings store keeps a count of today’s questions for two days.

## Who can see the stats

People allowed to sign in by your console’s Cloudflare Access policy can see the stats and change settings. The Worker checks Access’s signed token again itself, so a missing policy keeps it closed.

## Agent access (off unless you switch it on)

When you turn on Agent access in Settings, an agent with an allowed Cloudflare Access service token can read stats from your console’s `/mcp` endpoint. The token grants access to the four read-only tools. Responses can include site names, totals, top pages, referrers, campaign names, countries and recent page views with their timestamps, paths, devices and browser families. Waggle sends results only in response to the client’s request and stores no MCP chat or service credential. The client and its model provider may receive or retain these results under their own privacy policies. Turn Agent access off in Settings or revoke the token in Cloudflare to stop access.

## Deploy pins and Usage

If you add the optional Cloudflare read secret to the console Worker, Waggle reads your account’s Worker Custom Domains, Pages project domains, release times, Worker request totals and KV operation counts. It matches releases against your configured sites and shows the results only behind Cloudflare Access. The Worker keeps a short in-memory cache. Account API requests stay with Cloudflare and carry no visitor data. The secret stays in the Worker’s secret binding.

## Search Console (off unless you switch it on)

When enabled, opening a site in Waggle can send its Search Console property name and the requested dates to Google. The console Worker exchanges your OAuth client credentials and refresh token for an access token. Your credentials live in Worker secrets. Google returns search phrases, clicks, impressions and average positions. Waggle keeps the results briefly in Worker and browser memory. It sends no Waggle page views or visitor data to Google. You can switch the feature off in Settings or revoke the credentials in Google.

## How long

Cloudflare drops Analytics Engine data after about 90 days. There is no delete for it before then. Salts go after about two days. Settings stay in KV until you uninstall.

## Third parties

Workers AI, used by Ask, runs in your own Cloudflare account. The console loads no outside scripts, fonts or images. Site icons are fetched by your console Worker from your sites’ home pages, or from wherever those pages say their icon lives (often a CDN). No visitor data goes with those requests. Your optional MCP client may share tool results with its own provider.
