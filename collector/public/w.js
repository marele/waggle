/* Waggle snippet · MIT · cookieless, one beacon per page view */
(function () {
  var s = document.currentScript;
  if (!s || !s.src) return;
  var api = new URL("/v", s.src).href;
  var KEY = "waggle-ignore";
  var q = new URLSearchParams(location.search);
  var cfg = window.waggle = window.waggle || {};
  var queued = Array.isArray(cfg.q) ? cfg.q.slice(0, 50) : [];
  cfg.q = [];
  cfg.track = function () {};
  // A small note on the page, so the person knows the switch took (styled in JS: no stylesheet, CSP-safe).
  // With an action, the note carries one button; nothing changes until it's clicked.
  function note(text, action) {
    function show() {
      var n = document.createElement("div"), st = n.style, t = document.createElement("span");
      n.setAttribute("role", "status"); t.textContent = text; n.appendChild(t);
      st.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:12px;max-width:calc(100vw - 32px);padding:10px 14px;border-radius:10px;background:#1c1f23;color:#edeef0;font:500 14px/20px system-ui,-apple-system,sans-serif;box-shadow:0 0 0 .5px #ffffff24,0 12px 32px -8px #0000008c;transition:opacity .3s";
      var held = false, b = null, gone = function () { st.opacity = "0"; setTimeout(function () { n.remove(); }, 400); };
      if (action) {
        b = document.createElement("button");
        b.type = "button"; b.textContent = action[0];
        b.style.cssText = "flex:none;padding:4px 10px;border:0;border-radius:6px;background:#edeef0;color:#0a0b0d;font:600 14px/20px system-ui,-apple-system,sans-serif;cursor:pointer";
        b.onclick = function () { action[1](); t.textContent = action[2]; b.remove(); b = null; held = false; };
        n.appendChild(b);
        n.onpointerenter = n.onfocusin = function () { held = true; }; // reading or reaching for the button: keep it
        n.onpointerleave = function () { held = false; };
      }
      document.body.appendChild(n);
      (function wait() { setTimeout(function () { if (held) wait(); else gone(); }, 4000); })();
    }
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show, { once: true });
  }
  var optedOut = false; // this page, whatever storage allows
  try {
    // Ignore this browser: open any page once with ?waggle-ignore=1 (takes effect at once, the safe way).
    // ?waggle-ignore=0 only offers the undo: a link someone else sent can't switch counting back on.
    if (q.get(KEY) === "1") {
      optedOut = true;
      var kept = false; try { localStorage.setItem(KEY, String(Date.now())); kept = !!localStorage.getItem(KEY); } catch (e) {}
      note(kept ? "Waggle: this browser no longer counts on " + location.hostname + "." : "Waggle: this page doesn’t count. This browser won’t keep the choice, so add ?waggle-ignore=1 again on other pages.");
    }
    else if (q.get(KEY) === "0") {
      if (localStorage.getItem(KEY)) note("Waggle: this browser doesn’t count on " + location.hostname + ".", ["Count me again", function () { localStorage.removeItem(KEY); }, "Waggle: this browser counts again on " + location.hostname + "."]);
      else note("Waggle: this browser already counts on " + location.hostname + ".");
    }
    if (localStorage.getItem(KEY)) { localStorage.setItem(KEY, String(Date.now())); return; } // refresh beats Safari's 7-day expiry
  } catch (e) {}
  if (optedOut) return; // asked on this page: never sent, even when the browser refuses to store the choice
  // A preference that can't be read counts as opted out: a blocked check never sends.
  function ignored() { try { return !!localStorage.getItem(KEY); } catch (e) { return true; } }
  if (navigator.webdriver) return;

  function nav() {
    try { var e = performance.getEntriesByType("navigation")[0]; return e && e.type || "navigate"; } catch (e) { return "navigate"; }
  }
  // The page as a route template, when the site gives one: window.waggle = { path: "/invite/:code" } before
  // this script, or data-waggle-path="/invite/:code" on this script tag or on <html>. Then the real
  // address never leaves the browser.
  function path() {
    var t = cfg.path || s.getAttribute("data-waggle-path") || document.documentElement.getAttribute("data-waggle-path");
    return typeof t === "string" && t.charAt(0) === "/" ? t : location.pathname;
  }
  // Same-site moves the browser hides the referrer for (a strict Referrer-Policy, rel=noreferrer): where
  // the browser has the Navigation API, it names the page this one was opened from, and a page of this
  // site means a move within it. Nothing is stored for it (no cookie, no storage: no consent needed).
  // A hint only; the collector still checks it's this site.
  function cameFromHere() {
    try { var f = window.navigation && navigation.activation && navigation.activation.from; return !!(f && f.url && new URL(f.url).hostname === location.hostname); } catch (e) { return false; }
  }
  var internal = !document.referrer && cameFromHere();
  var pending = Promise.resolve(), unsent = [];
  function send(n, event, props) {
    if (ignored()) return; // opted out on another page, then came back through the back/forward cache
    var r = "";
    try { r = document.referrer ? new URL(document.referrer).hostname : internal ? location.hostname : ""; } catch (e) {}
    var hit = { h: location.hostname, p: path().slice(0, 300), r: r.slice(0, 253), n: n, u: (q.get("utm_source") || "").slice(0, 64), m: navigator.maxTouchPoints > 1 ? 1 : 0 }; // m: a touch screen (iPadOS asks for desktop sites as a Mac)
    if (event) hit.event = event; // no start date from the browser: only keyed server events carry one
    var body = JSON.stringify(hit);
    if (unsent.length >= 60) return; // a page stuck behind a dead network keeps at most 60 waiting (above the 50 a prerender can hold)
    var item = { body: body }; // its own identity: two identical beacons are still two
    unsent.push(item);
    pending = pending.then(function () {
      var i = unsent.indexOf(item);
      if (i < 0) return; // already sent when the page was left
      unsent.splice(i, 1);
      if (ignored()) return;
      return post(body);
    }).catch(function () {}).then(function () {
      // The collector matches strictly increasing receipt milliseconds.
      return new Promise(function (resolve) { setTimeout(resolve, 1); });
    });
  }
  function post(body) { return fetch(api, { method: "POST", body: body, keepalive: true, credentials: "omit", referrerPolicy: "no-referrer" }); }
  // Leaving the page: whatever is still waiting behind a slow request goes now, in order, with keepalive.
  addEventListener("pagehide", function () {
    while (unsent.length) { var b = unsent.shift().body; if (!ignored()) try { post(b).catch(function () {}); } catch (e) {} }
  });
  cfg.track = function (name, props) {
    if (typeof name !== "string" || name.length > 64 || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(name) ||
        name === "paid" || name === "boot" || (props && (props.amount !== undefined || props.currency !== undefined))) return;
    if (document.prerendering) {
      if (queued.length < 50) queued.push([name, props]);
      return;
    }
    send("spa", name, props || {});
  };
  function flush() {
    var calls = queued;
    queued = [];
    calls.forEach(function (args) { if (Array.isArray(args)) cfg.track(args[0], args[1]); });
  }
  // Prerendered pages count only once they’re actually shown.
  if (document.prerendering) document.addEventListener("prerenderingchange", function () { send("prerender"); flush(); }, { once: true });
  else { send(nav()); flush(); }
  // Pages restored from the back/forward cache don't rerun scripts; count them as views.
  addEventListener("pageshow", function (e) { if (e.persisted) send("back_forward"); });
})();
