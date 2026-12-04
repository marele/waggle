import { test } from "node:test";
import assert from "node:assert/strict";
import { accessFrom } from "../shared/access.js";

const aud = "0123456789abcdef".repeat(4); // obviously fake: a real AUD tag is 64 hex characters too
const con = "https://waggle.abc123.workers.dev";
const jwt = (p) => "x." + Buffer.from(JSON.stringify(p)).toString("base64url") + ".sig";
const loc = (q = {}, host = "team-1.cloudflareaccess.com", path = "/cdn-cgi/access/login/waggle.abc123.workers.dev") =>
  `https://${host}${path}?` + new URLSearchParams({ kid: aud, redirect_url: "/", ...q });

test("reads team and AUD from Access's redirect", () => {
  assert.deepEqual(accessFrom(loc(), con), { team: "team-1.cloudflareaccess.com", aud });
  assert.deepEqual(accessFrom(loc({ meta: jwt({ aud, hostname: "waggle.abc123.workers.dev" }) }), con), { team: "team-1.cloudflareaccess.com", aud });
});

test("refuses anything that isn't Access guarding this console", () => {
  assert.equal(accessFrom(loc({}, "evil.example.com"), con), null);
  assert.equal(accessFrom(loc({}, "team.cloudflareaccess.com.evil.io"), con), null);
  assert.equal(accessFrom(loc().replace("https:", "http:"), con), null);
  assert.equal(accessFrom(loc({}, undefined, "/cdn-cgi/access/login/other.workers.dev"), con), null);
  assert.equal(accessFrom(loc({ kid: "abc" }), con), null);
  assert.equal(accessFrom(loc({ meta: jwt({ aud: "f".repeat(64), hostname: "waggle.abc123.workers.dev" }) }), con), null);
  assert.equal(accessFrom(loc({ meta: jwt({ aud, hostname: "other.workers.dev" }) }), con), null);
  assert.equal(accessFrom(loc({ meta: "garbage" }), con), null);
  assert.equal(accessFrom(null, con), null);
  assert.equal(accessFrom("/relative", con), null);
});
