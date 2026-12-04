# Install Waggle with your coding agent

Say this to Claude Code, Codex, Cursor or any agent that can run commands:

> Install Waggle from github.com/marele/waggle for my sites.

It reads [AGENTS.md](AGENTS.md) and does the rest. In Claude Code you can also add the plugin and type `/waggle:setup`:

```
/plugin marketplace add marele/waggle
/plugin install waggle@waggle
```

## What you do

Three things, each one when your agent asks:

1. **Allow** Cloudflare's sign-in for wrangler, Cloudflare's own command-line tool (on a remote machine: open the link it gives on any device and enter the code).
2. **Protect the console with Access:** on the page your agent links, click Protect this Worker behind Access → All traffic, then a policy with Include → Emails → your email address → Apply (if only presets show, create that policy first in Zero Trust → Access controls → Policies, then pick it). (The preset “Cloudflare account” policy lets in every member of your Cloudflare account: fine if that’s only you, or a team.) New to Zero Trust? Cloudflare first asks you to pick a team name and the Free plan (up to 50 people; the card it asks for isn't charged); then reopen the same link.
3. **Say yes** to the one-line change on each site, and again to publishing it, then open your site from a phone on mobile data: the visit shows in the console in about a minute (your own network isn’t counted).

A brand-new Cloudflare account adds one more: switch on Analytics Engine (one click, free).

## What your agent does

Clones Waggle to `~/waggle`, deploys two small Workers to your account, picks up the Access settings itself, adds the line to your sites once you say yes, and checks it's live. It never asks for an API token, and none goes into the chat: sign-in is Cloudflare's own browser login.

Prefer to do it by hand? See [README.md](README.md#install).
