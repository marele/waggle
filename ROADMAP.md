# Roadmap

What Waggle does today, and what’s coming. No dates; things ship when they’re right. Ideas and votes are welcome in [Issues](https://github.com/marele/waggle/issues). Release notes live on [projectwaggle.com/updates](https://projectwaggle.com/updates/).

## Already in

- People, visits and page views for every site, for today, yesterday, the last 7, 30 or 90 days, or a month
- Live visits with filters, countries on a dot map, referrers, pages and `utm_source`
- Bots and link previews dropped before anything is stored; your own visits left out of your numbers
- Install by hand (`npm run setup`) or by your coding agent, in one sentence
- The console locked behind Cloudflare Access, with no passwords
- Ask AI: questions about your numbers in plain words, through Workers AI (off by default)
- Read-only MCP access to your stats from your own agent (off by default)
- Deploy pins on Home and site charts for Workers and Pages with custom domains
- Usage shows Waggle’s share of Cloudflare’s free daily allowances
- Named events from sites and servers, including payments that can be used as funnel steps, and funnels for each site
- Google Search Console queries on each site page. Off by default.
- Chart notes, custom date ranges and filters with several values

## Maybe later

- A dedicated Sales view may return.

## Not planned

- Cookies, fingerprinting or anything that follows a person across days or sites
- A hosted version. Waggle stays in your own Cloudflare account.
