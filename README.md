# Waggle

![Waggle: open-source analytics for sites and apps on Cloudflare Workers](docs/banner.png)

Open-source, cookieless analytics for sites and apps on Cloudflare Workers, and for any other site, running inside your own Cloudflare account. No third party, no cookies, no stored IPs.

Worker bees do a waggle dance to tell the hive where the flowers are. Here, Workers tell you where your visitors come from.

## Install

**You need:** Node 22.12+, npm, Git, and a Cloudflare account (the free plan works). Check with `node -v`, `npm -v` and `git --version`.

**Zero Trust is free.** Waggle keeps your stats private with Cloudflare Access, part of Zero Trust’s free plan (up to 50 people). If your account has never used it, Cloudflare asks once for a team name, the Free plan and card details. The card isn’t charged.

**With your coding agent:** tell it “Clone github.com/marele/waggle into ~/waggle, read its AGENTS.md, then install Waggle for my sites.” In your browser you approve the Cloudflare sign-in and protect the console with Access; in chat you pick your sites, and the agent asks before it edits or publishes a site. A brand-new Cloudflare account can add a click or two. More in [INSTALL.md](INSTALL.md).

**By hand:**

```sh
git clone https://github.com/marele/waggle ~/waggle && cd ~/waggle
npm ci
npm run setup
```

Use one folder per install (the examples use `~/waggle`); setup keeps its record there. On Windows, in PowerShell, use `"$env:USERPROFILE\waggle"` as the folder and run each command on its own line.

Setup opens a page in your browser that follows along live: each step, buttons for your clicks, your sites as checkboxes (`--no-page` keeps it all in the terminal). It signs you in to Cloudflare, suggests the domains on your account (you can also type any hostname, or add sites later in Settings), deploys two small Workers and walks you through locking the console with Access. It reads the result itself; nothing to paste back. When it asks: open the console Worker’s Access tab (set up Zero Trust on the Free plan first if Cloudflare asks, then reopen the same link), choose **Protect this Worker behind Access → All traffic → Include → Emails**, enter your address and click **Apply**. “Cloudflare account members” is the option for a team.

Over SSH, in a container, or if no browser opens, run `npm run setup -- --device`: it prints a link and a code to open on any device. If a Cloudflare token is already set in your terminal, setup names its account and asks before using it.

**Then add the line setup prints** to the shared `<head>` of each site and publish the site:

```html
<script defer referrerpolicy="no-referrer" src="https://waggle-collector.YOUR-SUBDOMAIN.workers.dev/w.js"></script>
```

Open the console and sign in. **Send a test visit** checks the console’s side; `npm run verify -- yoursite.com` checks the line is live on your page, or open your site from a phone on mobile data: the visit shows in about a minute. Opening the console marks your own network as yours, so visits from it aren’t counted (see below).

On a brand-new Cloudflare account, setup also asks you to switch on Analytics Engine (one click, free).

Setup keeps its own record in the folder (`.waggle-state.json` and the setup page’s files). On macOS and Linux those are owner-only; on Windows they take the folder’s permissions, so keep the clone in your own user folder.

**Try it first, no account needed:** after `npm ci`, run `npm run preview` and open http://localhost:8787/?demo=7 for the console on generated data. Ctrl+C stops it; set `PORT` if 8787 is taken.

## How it works

Two Workers in your account: a public **collector** that the snippet on your sites sends each page view to, and the **console**, behind Cloudflare Access, that reads them back.

- **Why its own collector:** a page view is decided in one place. It drops bots and link previews, leaves your own visits out of your numbers, tells visits apart from page views, and counts people with the daily hash. For your own visits it keeps a bare marker with no path, source or device so the waiting screen can show they arrived. It also means your sites can be hosted anywhere, not only behind Cloudflare.
- **What it uses from Cloudflare:** Workers (collector and console), Analytics Engine (one row per page view, queried with SQL), Workers KV (settings and daily salts), Access (the login) and, if you switch Ask on, Workers AI. It does not read Cloudflare Web Analytics or your zones’ traffic analytics.

## What it counts

- **People:** a person counts once a day per site. No cookie: a hash of a random daily salt, the IP, the browser and the site. The salt is deleted after about two days (just over three after a change to a timezone further west), so the hash can’t be reversed or linked across days or sites.
- **Visits:** arriving from somewhere else (or directly). Moving between pages of your site, reloads and back/forward are page views, not visits.
- **Page views:** every page shown. Bots, crawlers, link previews and headless browsers are left out, and so is a browser that blocks storage for your site (the snippet can’t read the opt-out there, so it sends nothing).
- **Single-page apps** count full page loads only: page changes made without a reload (client-side routing) aren’t counted yet.
- **Busy days:** when a site gets a lot of traffic, Cloudflare keeps a sample of page views and weights the totals back up. Visits and page views stay accurate; people and the list of single page views become estimates, and the console says “about” when that happens (a change between two estimates gets a ~). People also say “about” for a day some views arrived without a people count (the daily salt wasn’t ready, or the settings store was unreachable); the views still count.
- **Days** are counted on the day a view arrived, in your timezone then. Changing the timezone applies from that day on; days already counted keep theirs.
- **Visits** use the referrer. When a browser hides it on a move within your site (a strict Referrer-Policy, `rel=noreferrer`), the snippet asks the browser’s Navigation API which page the tab came from; Chrome and Edge answer, other browsers may count that move as a new direct visit. Nothing is stored for it. A link tagged with `utm_source` always counts as a visit from that source, even from your own pages.
- Your own visits are left out: opening the console marks the network you’re on as yours for 7 days, on every site (switch it off in Settings). On mobile data, open the console on the phone once too. This is coarse: everyone else on that network (an office, a café, a shared Wi-Fi) is left out too. Settings shows how many networks are marked and lets you forget the others; Health shows how many views were left out as yours today. Shared relays (iCloud Private Relay, Cloudflare WARP) are never marked. For one browser anywhere, open a site with `?waggle-ignore=1` instead. `localhost` and preview addresses never count.

Full details: [PRIVACY.md](PRIVACY.md).

## Settings

Open **Settings** in the console’s dock to add or remove sites, choose whether your own visits count, set your timezone and name, switch Ask on or off, see who can sign in, and check Health: which sites have had page views, whether the settings store answers, and roughly how many of Cloudflare’s free reads Waggle used today (counted from midnight UTC, when Cloudflare resets them). Changes reach the console within about two minutes and the counter within about six (it reads your settings once every 5 minutes per Cloudflare location, so its reads don’t grow with your traffic; if the store is ever unreachable it keeps counting with the last copy it had, or the last saved copy). No redeploy. Anyone who can sign in to the console can change settings. Two changes made from different places within the same minute can still overwrite each other (Cloudflare’s settings store has no locking); when that happens Settings says the change didn’t stick, and always shows what was saved.

## Ask

Ask questions about your numbers in plain words: “Why is the blog ahead today?”, “Where did yesterday’s visits come from?”. Press ⌘K on macOS or Ctrl+K elsewhere (or the Ask button beside the dock) and a side chat opens with the page still visible: your question on the right, a short answer on the left with your sites linked, a small chart under it when one helps, and two follow-ups to tap.

- **Off by default.** Switch it on in Settings → Ask AI. While it’s off there’s no button, no shortcut, and the console refuses questions. Switching it off takes effect within about a minute (Cloudflare’s settings store takes that long to reach every edge).
- **Where your data goes:** the question and the numbers on your screen go to Workers AI inside your own Cloudflare account. When a question names a site, a source or a page, Waggle also looks up the matching page views from the last 30 days and daily totals for the last 92 (paths and sources reduced to plain characters first). Nothing leaves Cloudflare.
- **Cost:** free up to Cloudflare’s daily Workers AI allowance. Waggle caps Ask at about 100 questions a day, counted in your settings store (one write per question). The cap is approximate, since the store syncs across Cloudflare’s edge within about a minute, but it fails closed: if the count can’t be written, no answer. Health shows today’s count. Each question counts as 3 of the console’s 60 reads an hour and uses up to three of the 10,000 free daily Analytics reads.
- **Installs from before Ask** need `npm run deploy` once to add the AI binding; Settings says so if it’s missing.

## Search Console

1. In your own Google Cloud project, enable the Google Search Console API and create a Web application OAuth client. Configure the consent screen and give your Google account access to the Search Console properties you want to see.
2. In [Google’s OAuth Playground](https://developers.google.com/oauthplayground/), use the gear menu to select your own OAuth credentials and offline access. Add `https://developers.google.com/oauthplayground` as an authorized redirect URI for the client. Authorize the scope `https://www.googleapis.com/auth/webmasters.readonly` and exchange the authorization code for a refresh token. Use the same Google account that has access to the properties. If Google expires the refresh token while your app is in testing, authorize it again.
3. From the console Worker folder, run these commands one at a time. Paste each value into its Wrangler prompt.

   ```sh
   cd ~/waggle/console
   WRANGLER_LOG_SANITIZE=true npx wrangler secret put GSC_CLIENT_ID
   WRANGLER_LOG_SANITIZE=true npx wrangler secret put GSC_CLIENT_SECRET
   WRANGLER_LOG_SANITIZE=true npx wrangler secret put GSC_REFRESH_TOKEN
   ```

4. Open **Settings → Search Console → On**, then open a Waggle site page. Waggle tries the domain property, then the HTTPS URL-prefix properties for the configured host and its bare or www address. The board shows up to 10 queries by clicks, with impressions and average position, for 28 days ending two days ago in Google’s reporting timezone. It uses Google’s quota and costs zero Analytics reads. Health shows the query limit.

## Ask from your own agent (MCP)

Ask “How did my sites do yesterday?” or “Which campaigns sent the most visits this week?” Your agent reads the same counts as Home through your console’s `/mcp` endpoint. Ask AI can stay off.

1. Open the live Waggle console and confirm **Settings → Agent access** is present. If it’s missing, run `npm run update` and check again before adding the Service Auth policy. Earlier versions treat service tokens like browser sign-ins, including for settings changes.
2. In Cloudflare Zero Trust, open **Access controls → Service credentials → Service Tokens → Create Service Token**. Name it for your agent, set an expiry and generate it. Keep the **Client ID** and **Client Secret** in your local secret manager. Cloudflare shows the secret once.
3. Open **Access controls → Applications → your Waggle console app → Configure → Policies → Add a policy**. Choose **Service Auth** as the action. Under **Include**, choose **Service Token** and pick the token you just created. Save the policy and the application. Keep the existing browser sign-in policy. Use the existing app that covers the console’s whole address, including `/mcp`. Remove this Service Auth policy before reverting to a console version without Agent access.
4. In Waggle, open **Settings → Agent access → On**. Give the client below your console URL with `/mcp` appended. Load `WAGGLE_ACCESS_ID` and `WAGGLE_ACCESS_SECRET` from your secret manager into the client’s environment.

**Claude Code** (run in your project):

```sh
claude mcp add --transport http --scope project waggle https://waggle.YOUR-SUBDOMAIN.workers.dev/mcp \
  --header 'CF-Access-Client-Id: ${WAGGLE_ACCESS_ID}' \
  --header 'CF-Access-Client-Secret: ${WAGGLE_ACCESS_SECRET}'
```

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.waggle]
url = "https://waggle.YOUR-SUBDOMAIN.workers.dev/mcp"
env_http_headers = { "CF-Access-Client-Id" = "WAGGLE_ACCESS_ID", "CF-Access-Client-Secret" = "WAGGLE_ACCESS_SECRET" }
```

**Claude Desktop** (merge into its local config, using the `mcp-remote` bridge with Node.js):

```json
{
  "mcpServers": {
    "waggle": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "https://waggle.YOUR-SUBDOMAIN.workers.dev/mcp",
        "--transport", "http-only",
        "--header", "CF-Access-Client-Id:${WAGGLE_ACCESS_ID}",
        "--header", "CF-Access-Client-Secret:${WAGGLE_ACCESS_SECRET}"
      ]
    }
  }
}
```

Restart the client with those environment variables. The four tools are read-only. `overview` costs up to two Analytics reads, `top` and `live` one each, and `sites` none. Reads count in Health. All agents on the console share up to 1,440 Analytics reads per UTC day. For a date span, use `range: "span"` with inclusive `from` and `to` dates in the console’s timezone. An agent may share tool results with its model provider. Switch the endpoint off in Settings or revoke the agent’s token in Cloudflare. See [PRIVACY.md](PRIVACY.md).

## Deploy pins and Usage

Open **Settings → View Usage** for Waggle’s share of the free daily allowances, which reset at midnight UTC. The Analytics Engine meters work with the standard install. They estimate reads and writes from Waggle’s datasets, including test rows and the read meter itself.

An optional read-only API token adds Worker requests and KV operations to Usage and marks releases on the Home and site charts. Create an account-owned token in the account running Waggle with the permissions for the features you want.

| Account permission | Adds |
|---|---|
| Workers Metadata Read-Only | Releases for Workers on Custom Domains |
| Pages Metadata Read | Successful production releases for Pages on custom domains |
| Account Analytics → Read | Requests for the Waggle Workers and operations on Waggle’s two KV stores |

Add it to the console Worker from the install folder:

```sh
cd ~/waggle/console
WRANGLER_LOG_SANITIZE=true npx wrangler secret put CF_READ_TOKEN
```

Waggle matches deploys to configured sites by hostname and shows recent Cloudflare history within the chart’s range. A Worker attached only through a zone route has no pins. Usage shows estimates and can lag. Cloudflare’s limits apply to your whole account. If a scope is missing, the related panel or pins explain why. Health and site counting keep working.

## Events and funnels

Send a named event with `window.waggle.track("signup")`. Use lowercase snake case, up to 64 characters. If your first call can run before `w.js` loads, put this stub before the snippet in a script your site allows:

```js
window.waggle = window.waggle || {};
window.waggle.q = window.waggle.q || [];
window.waggle.track = window.waggle.track || function (name, props) {
  if (window.waggle.q.length < 50) window.waggle.q.push([name, props]);
};
```

For payments or events from a webhook, add an optional write key to the **collector** with `WRANGLER_LOG_SANITIZE=true npx wrangler secret put EVENT_WRITE_KEY` from `~/waggle/collector`. Use a long random value shared with your server’s secret store. The endpoint stays off until you add this key. Keep it on your server.

```sh
curl -X POST 'https://waggle-collector.YOUR-SUBDOMAIN.workers.dev/e' \
  -H "Authorization: Bearer ${EVENT_WRITE_KEY}" \
  -H 'Content-Type: application/json' \
  --data '{"site":"example.com","event":"paid","amount":12,"currency":"USD","since":"2026-12-01"}'
```

Replace the sample site and date with a configured site and the customer’s actual start date in the console’s timezone. You can also send an ISO timestamp in UTC. Send each dated event once per customer. Dated events carry only the site, event, receipt time, start day, age and any amount and currency. An undated event can include a `path`. Only keyed server events can send `since`, `paid` or monetary amounts; a date sent from a browser is ignored, so nobody can change how a funnel counts from outside. Send payments as `paid` events and use them as funnel steps.

Open **Funnels** and pick **Use this** on a suggestion or **Start from scratch**. Steps can be events, pages or path patterns like `/blog/*`. Waggle follows ordered steps by visitor on the same day. When later events carry start dates, it estimates completion by cohort, with a same-day, 7-day or 30-day window. Recent cohorts stay out of that rate until their window closes. A funnel costs two reads per site and range. Busy ranges may need a shorter range to fit the row limit.

## Update

```sh
npm run update
```

Pulls the latest Waggle and redeploys both Workers. Your settings, everything counted and the collector’s address (a Custom Domain, workers.dev off) stay.

## Uninstall

```sh
npm run uninstall
```

Removes both Workers and the two KV stores after you type `uninstall`: only the ones this folder made or adopted, checked by identity, one at a time. If a Waggle-named Worker it can’t vouch for is still there, the stores stay until you’ve sorted it out. Then take the script line off your sites and delete the console’s Access app (Zero Trust → Access → Applications). Counted page views can’t be deleted early; Cloudflare drops them after about 90 days.

## Limits

Waggle runs on Cloudflare’s free tier: 100,000 Worker requests a day across your account (each page view is one), data kept for about 90 days.

| | Workers Free | Workers Paid (from $5 a month) |
|---|---|---|
| Page views counted | 100,000 a day (shared with your other Workers) | 10 million a month included |
| Console reads (Analytics Engine SQL) | 10,000 a day | 1 million a month included |
| History | about 90 days | about 90 days |
| Waggle features | all | all |

Paid doesn’t unlock anything in Waggle; it lifts Cloudflare’s daily caps. Limits as Cloudflare lists them in December 2026; check [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Analytics Engine pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing/) for current numbers.

**The collector is public.** It has to be: every visitor’s browser sends it a page view. Anyone can send it requests, and requests it turns away (not one of your sites, a bot, too many at once) still count toward your account’s 100,000 free Worker requests a day, shared with your other Workers. Waggle drops floods from one network on one site, far above what a person does. There is no daily cap for the collector as a whole, on purpose: a cap can’t tell a flood from a real spike (a post doing well), and real visits are never dropped. Only Cloudflare can stop requests before they reach a Worker. If that ever matters, move the collector to a domain on your Cloudflare account:

1. Workers & Pages → `waggle-collector` → Settings → Domains & Routes → Add → Custom Domain, e.g. `stats.example.com`.
2. Security → WAF → Rate limiting rules: match that hostname and the path `/v`. Free plans include one rule.
3. Optional: in the same Domains & Routes panel, switch the `workers.dev` route off, so the rule can’t be walked around.
4. Run `npm run deploy`. Setup reads both settings back from Cloudflare, keeps them on this and every later deploy and update, points the console at the new address, and prints the new script line. Swap it in on your sites (`npm run verify` checks them).

## Known limits

Edge cases we know about and chose not to engineer around:

- **Two setups at once in one folder.** Setup takes a lock, but two runs started in the same instant in the same folder can still both get through. Run one at a time.
- **A Worker swapped during uninstall.** Uninstall checks each Worker is the one this folder deployed, then deletes it. If someone replaces it in the moment between that check and the delete, the replacement goes.
- **Sites with a `strict-dynamic` Content-Security-Policy.** Whether the script line runs there depends on the page’s own loader, which `npm run verify` can’t see. Verify says so; open the site and check Live for the page view.
- **Many sites.** Each site gets its own daily series, so at around 100 sites the Home screen reads more rows and loads more slowly.

## Roadmap

What’s in and what’s next: [ROADMAP.md](ROADMAP.md).

## Contributing

Changing the console or the setup page? [DESIGN.md](DESIGN.md) has the tokens, type scale and components; `npm test` and `npm run shots` check them. `npm run preview` serves the console on demo data at http://localhost:8787/?demo=7 (`?demo` runs only there: generating it is too much work for a Worker on the free plan).

Changed a query in `console/src/query.js`? Run `npm run sqlcheck` from your install folder (or `npm run sqlcheck -- --from=<install folder>`): it runs every console query once against Cloudflare’s real Analytics SQL API on your own account, with the parameters the console builds, and prints ok or fail per query (exit 1 on any fail). The unit tests mock the API, so only this catches a query the real SQL dialect refuses. It only reads, using your wrangler login, which stays in memory.

---

MIT · by [Max Marele](https://maxmarele.com)

Waggle is an independent open-source project, not affiliated with, endorsed by or sponsored by Cloudflare, Inc. Cloudflare, Cloudflare Workers, Workers KV, Workers AI and Cloudflare Access are trademarks of Cloudflare, Inc.
