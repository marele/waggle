// The design system's wiring: one tokens block, read by the setup page, matching the allow-list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DESIGN } from "../shared/design.js";

const css = readFileSync(new URL("../console/client/app.css.txt", import.meta.url), "utf8");
const block = css.match(/\/\* tokens:start[\s\S]*?\/\* tokens:end \*\//)?.[0] || "";
const tok = (n) => block.match(new RegExp(`--${n}:([^;]+);`))?.[1];

test("one tokens block at the top of the console CSS, and no other :root", () => {
  assert.ok(block, "tokens block missing");
  assert.ok(css.indexOf("/* tokens:start") < 400, "tokens block isn't at the top");
  assert.equal(css.replace(block, "").match(/:root\s*\{/g), null);
});

test("the setup page reads the tokens block instead of its own copy", () => {
  const page = readFileSync(new URL("../scripts/page.mjs", import.meta.url), "utf8");
  assert.match(page, /tokens:start/);
  assert.match(page, /__TOKENS__/);
  assert.doesNotMatch(page, /--canvas:#/);
});

test("allow-listed text colours are the token values", () => {
  for (const [k, v] of Object.entries(DESIGN.text)) assert.equal(tok(k), v, k);
});

test("type tokens are allowed sizes, and phones have no 14", () => {
  for (const m of block.matchAll(/--fs-(\d+):(\d+)px;--lh-\d+:(\d+)px/g)) {
    const [, , fs, lh] = m;
    const ok = DESIGN.type.desktop[fs]?.includes(+lh) || DESIGN.type.phone[fs]?.includes(+lh);
    assert.ok(ok, `${fs}/${lh} isn't in shared/design.js`);
  }
  assert.equal(DESIGN.type.phone[14], undefined);
});
