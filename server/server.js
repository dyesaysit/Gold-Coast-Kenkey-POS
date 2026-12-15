/*
 * server/server.js
 * Phase 2 optional server (see docs/ROADMAP.md). Serves the existing POS app to
 * every device on the same Wi-Fi and exposes a small REST API backed by SQLite,
 * so the till and phones share one live dataset.
 *
 * Zero external dependencies: Node's built-in http + node:sqlite only.
 * Run with:  npm start        (adds the --experimental-sqlite flag)
 *        or  node --experimental-sqlite server/server.js
 */
"use strict";

var http = require("node:http");
var fs = require("node:fs");
var path = require("node:path");
var os = require("node:os");
var db = require("./db.js");
var license = require("./license.js");
var gambot = require("./gambot-license.js");
var seedLoader = require("./seed-loader.js");

var PROJECT_ROOT = path.join(__dirname, "..");
// The database must live in a WRITABLE location. When packaged (e.g. Electron),
// the install folder is read-only, so the host sets GCKPOS_DATA_DIR to a per-user
// data path (Electron: app.getPath("userData")). Falls back to server/data for
// plain `npm start` during development.
var DATA_DIR = process.env.GCKPOS_DATA_DIR || path.join(__dirname, "data");
var DB_FILE = path.join(DATA_DIR, "gckpos.db");
// Default 4000, not 3000, since 3000 is a common port for other dev servers.
// If the chosen port is busy the server hunts upward for a free one (below).
var PORT = Number(process.env.PORT) || 4000;
var MAX_PORT_TRIES = 15;
// Bind localhost-only by default so a single-machine install never exposes the
// (currently login-less) API to the network. Set GCKPOS_HOST=0.0.0.0 to allow
// phones / other devices on the SAME TRUSTED Wi-Fi to connect.
var HOST = process.env.GCKPOS_HOST || "127.0.0.1";
var LAN_ENABLED = HOST === "0.0.0.0" || HOST === "::";

// --- database bootstrap --------------------------------------------------
if (!fs.existsSync(DATA_DIR)) { fs.mkdirSync(DATA_DIR, { recursive: true }); }
var store = db.open(DB_FILE);
// A fresh install starts EMPTY so the app's first-run setup wizard runs — the
// owner sets their OWN business name, admin PIN, currency and logo, and starts
// with a few editable sample products. No demo accounts (no default PINs).
// Set GCKPOS_SEED_DEMO=1 to preload the full demo catalogue for testing instead.
if (process.env.GCKPOS_SEED_DEMO) {
  if (store.seedIfEmpty(seedLoader.loadSeedData(PROJECT_ROOT))) {
    console.log("Seeded the demo catalogue (GCKPOS_SEED_DEMO).");
  }
}

// Pre-loaded builds: if this package ships a business's exported data as
// server/preload-data.json and the database is still empty (first run), import
// it so the app opens ready-to-use with their menu, users and settings — no
// setup wizard. Clean builds simply don't include the file.
(function loadPreloadData() {
  var PRELOAD_FILE = path.join(__dirname, "preload-data.json");
  try {
    if (store.isEmpty() && fs.existsSync(PRELOAD_FILE)) {
      var preload = JSON.parse(fs.readFileSync(PRELOAD_FILE, "utf8"));
      store.importBackup(preload);
      console.log("Loaded bundled business data (preload-data.json).");
    }
  } catch (error) {
    console.error("Preload data could not be loaded:", error.message);
  }
})();

// --- static file serving -------------------------------------------------
var CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2"
};

// Security headers (docs/SECURITY.md section 3) — these can only be set as HTTP
// headers by a server, which is exactly what we now have.
function applyBaseHeaders(res) {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function sendJson(res, status, body) {
  applyBaseHeaders(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

// Only these top-level folders/files are meant for the browser. Everything else
// (server source, tests, docs, dotfiles, the database) is never served.
var PUBLIC_TOP_LEVEL = { "index.html": true, "css": true, "js": true, "images": true, "favicon.ico": true };

function serveStatic(req, res, urlPath) {
  var decoded = decodeURIComponent(urlPath.split("?")[0]);
  if (decoded === "/") { decoded = "/index.html"; }
  var target = path.normalize(path.join(PROJECT_ROOT, decoded));
  // Path-traversal guard: never serve outside the project root.
  if (target !== PROJECT_ROOT && target.indexOf(PROJECT_ROOT + path.sep) !== 0) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  // Only expose the browser-facing files; hide server code, docs, dotfiles, etc.
  var segments = decoded.split("/").filter(Boolean);
  var top = segments[0];
  var hidden = segments.some(function (s) { return s.charAt(0) === "."; });
  if (hidden || !top || !PUBLIC_TOP_LEVEL[top]) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  fs.readFile(target, function (err, content) {
    if (err) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    var type = CONTENT_TYPES[path.extname(target).toLowerCase()] || "application/octet-stream";
    applyBaseHeaders(res);
    res.writeHead(200, { "Content-Type": type });
    res.end(content);
  });
}

// --- request body reader (with a size cap) -------------------------------
var MAX_BODY_BYTES = 20 * 1024 * 1024; // 20 MB, matching the backup import cap
function readBody(req, callback) {
  var chunks = [];
  var total = 0;
  var tooBig = false;
  req.on("data", function (chunk) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) { tooBig = true; req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on("end", function () {
    if (tooBig) { callback({ tooBig: true }); return; }
    if (chunks.length === 0) { callback({ value: null }); return; }
    try { callback({ value: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
    catch (error) { callback({ parseError: true }); }
  });
  req.on("error", function () { callback({ parseError: true }); });
}

// --- authentication ------------------------------------------------------
// A login (PIN -> token) gates the mutating and secret-bearing endpoints, so
// the API is not wide open on the network. Tokens are in-memory (cleared on
// restart, which is fine — clients re-authenticate). PINs are verified against
// hashes in the database (server/db.js), never in plaintext.
var crypto = require("node:crypto");
var sessions = {};        // token -> { user }
var loginGuard = {};      // ip -> { fails, lockUntil }  (rate-limit login)
var LOGIN_MAX_FAILS = 5;
var LOGIN_LOCK_MS = 30000;

function issueToken(user) {
  var token = crypto.randomBytes(24).toString("hex");
  sessions[token] = { user: user };
  return token;
}
function tokenUser(req) {
  var h = req.headers.authorization || "";
  var m = /^Bearer\s+(.+)$/i.exec(h);
  return m && sessions[m[1]] ? sessions[m[1]].user : null;
}
function clientIp(req) { return (req.socket && req.socket.remoteAddress) || "unknown"; }
function requireAuth(req, res) {
  if (tokenUser(req)) { return true; }
  sendJson(res, 401, { ok: false, error: "Sign in required." });
  return false;
}

// License fields are server-authoritative: they are set only at first-run setup
// or via /api/activate, never exposed in read payloads, and never accepted from
// a settings write. This keeps a shared key off the wire and stops a client
// from clearing or forging its own licence/trial state.
var LICENSE_FIELDS = ["licenseKey", "trialStartedAt", "licenseLastSeen"];
function stripLicenseFields(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) { return settings; }
  var copy = Object.assign({}, settings);
  LICENSE_FIELDS.forEach(function (k) { delete copy[k]; });
  return copy;
}

// Unified licence state: a verified GamBot online licence wins; otherwise fall
// back to the offline trial anchor (and legacy stored key) so existing trial /
// pre-loaded installs keep working. Synchronous + offline-safe (used by the gate
// on every request).
function licenseState() {
  var g = gambot.localStatus(DATA_DIR);
  if (g.licensed) {
    return { status: "licensed", source: "gambot", licensedTo: g.licensedTo || null,
      edition: g.edition || null, tier: g.tier || null, lifetime: !!g.lifetime, expiresAt: g.expiresAt || null };
  }
  return license.status((store.getSettings() || {}).licenseKey); // { status: trial|expired|licensed, daysLeft }
}

// --- API routes ----------------------------------------------------------
function handleApi(req, res, urlPath) {
  var method = req.method;
  var parts = urlPath.split("?")[0].split("/").filter(Boolean); // ["api", ...]

  // GET /api/health  (public) — also reports whether first-run setup is needed
  if (method === "GET" && parts.length === 2 && parts[1] === "health") {
    var settings = store.getSettings() || {};
    sendJson(res, 200, {
      ok: true, mode: "server",
      businessName: settings.businessName || "",
      setupRequired: !store.anyCashier()
    });
    return;
  }

  // GET /api/license  (public) — current trial/licence status
  if (method === "GET" && parts[1] === "license" && parts.length === 2) {
    sendJson(res, 200, { ok: true, license: licenseState() });
    return;
  }

  // GET /api/network  (public) — whether Wi-Fi/LAN access is on and, if so, the
  // till's LAN IPv4 so phones & other PCs can open the POS in a browser. The
  // client composes the full URL using its own connection port.
  if (method === "GET" && parts[1] === "network" && parts.length === 2) {
    var lanIp = null;
    if (LAN_ENABLED) {
      var nets = os.networkInterfaces();
      var ifKeys = Object.keys(nets);
      for (var ni = 0; ni < ifKeys.length && !lanIp; ni++) {
        var list = nets[ifKeys[ni]] || [];
        for (var nj = 0; nj < list.length; nj++) {
          if (list[nj].family === "IPv4" && !list[nj].internal) { lanIp = list[nj].address; break; }
        }
      }
    }
    sendJson(res, 200, { ok: true, lanEnabled: LAN_ENABLED, address: lanIp });
    return;
  }

  // POST /api/activate  (public) — activate a key with GamBot, binding this PC
  if (method === "POST" && parts[1] === "activate" && parts.length === 2) {
    readBody(req, function (body) {
      var key = body && body.value && body.value.key;
      if (!key) { sendJson(res, 400, { ok: false, error: "Enter a licence key." }); return; }
      var s = store.getSettings() || {};
      gambot.activate(DATA_DIR, key, { businessName: s.businessName || "", countryCode: s.countryCode || "GM" })
        .then(function (r) {
          if (r.ok) { sendJson(res, 200, { ok: true, license: licenseState() }); }
          else { sendJson(res, 400, { ok: false, error: r.message, move: !!r.move, code: r.code }); }
        })
        .catch(function () { sendJson(res, 500, { ok: false, error: "Activation failed unexpectedly." }); });
    });
    return;
  }

  // POST /api/license/move  (public) — self-service move to THIS PC (frees the old)
  if (method === "POST" && parts[1] === "license" && parts[2] === "move" && parts.length === 3) {
    readBody(req, function (body) {
      var key = body && body.value && body.value.key;
      if (!key) { sendJson(res, 400, { ok: false, error: "Enter your licence key." }); return; }
      var s = store.getSettings() || {};
      gambot.move(DATA_DIR, key, { businessName: s.businessName || "", countryCode: s.countryCode || "GM" })
        .then(function (r) {
          if (r.ok) { sendJson(res, 200, { ok: true, license: licenseState(), nextMoveAllowedAt: r.nextMoveAllowedAt || null }); }
          else { sendJson(res, 400, { ok: false, error: r.message, code: r.code, nextMoveAllowedAt: r.nextMoveAllowedAt || null }); }
        })
        .catch(function () { sendJson(res, 500, { ok: false, error: "Move failed unexpectedly." }); });
    });
    return;
  }

  // POST /api/license/purchase/start  (public) — begin a Mobile Money purchase
  if (method === "POST" && parts[1] === "license" && parts[2] === "purchase" && parts[3] === "start" && parts.length === 4) {
    readBody(req, function (body) {
      var v = (body && body.value) || {};
      var s = store.getSettings() || {};
      gambot.purchaseStart(DATA_DIR, {
        businessName: s.businessName || "", countryCode: s.countryCode || "GM",
        contactName: v.contactName || "", contactEmail: v.contactEmail || "", contactPhone: v.contactPhone || ""
      }).then(function (r) {
        if (r.ok) { sendJson(res, 200, { ok: true, purchaseId: r.purchaseId, paymentUrl: r.paymentUrl, amount: r.amount, currency: r.currency }); }
        else { sendJson(res, 400, { ok: false, error: r.message, code: r.code }); }
      }).catch(function () { sendJson(res, 500, { ok: false, error: "Could not start the purchase." }); });
    });
    return;
  }

  // POST /api/license/purchase/status  (public) — poll a purchase; activates on paid
  if (method === "POST" && parts[1] === "license" && parts[2] === "purchase" && parts[3] === "status" && parts.length === 4) {
    readBody(req, function (body) {
      var purchaseId = body && body.value && body.value.purchaseId;
      if (!purchaseId) { sendJson(res, 400, { ok: false, error: "Missing purchase id." }); return; }
      gambot.purchaseStatus(DATA_DIR, purchaseId).then(function (r) {
        if (r.ok && r.status === "paid" && r.licenseKey) {
          var s = store.getSettings() || {};
          gambot.activate(DATA_DIR, r.licenseKey, { businessName: s.businessName || "", countryCode: s.countryCode || "GM" })
            .then(function (a) {
              if (a.ok) { sendJson(res, 200, { ok: true, status: "paid", license: licenseState() }); }
              else { sendJson(res, 200, { ok: true, status: "paid", licenseKey: r.licenseKey, activateError: a.message }); }
            });
          return;
        }
        if (r.ok) { sendJson(res, 200, { ok: true, status: r.status }); }
        else { sendJson(res, (r.code === "PURCHASE_NOT_FOUND" ? 404 : 400), { ok: false, error: r.message, code: r.code }); }
      }).catch(function () { sendJson(res, 500, { ok: false, error: "Could not check payment." }); });
    });
    return;
  }

  // POST /api/login  (public) — verify a PIN against the stored hash, issue token
  if (method === "POST" && parts[1] === "login" && parts.length === 2) {
    var ip = clientIp(req);
    var g = loginGuard[ip] || { fails: 0, lockUntil: 0 };
    if (g.lockUntil > Date.now()) {
      sendJson(res, 429, { ok: false, locked: true, error: "Too many attempts. Try again shortly." });
      return;
    }
    readBody(req, function (body) {
      var pin = body && body.value && body.value.pin;
      var user = pin ? store.verifyLogin(String(pin)) : null;
      if (user) {
        loginGuard[ip] = { fails: 0, lockUntil: 0 };
        sendJson(res, 200, { ok: true, token: issueToken(user), user: user });
      } else {
        g.fails += 1;
        if (g.fails >= LOGIN_MAX_FAILS) { g.fails = 0; g.lockUntil = Date.now() + LOGIN_LOCK_MS; }
        loginGuard[ip] = g;
        sendJson(res, 401, { ok: false, locked: g.lockUntil > Date.now(), error: "Incorrect PIN." });
      }
    });
    return;
  }

  // GET /api/me  — validate a token (used to restore a session after reload)
  if (method === "GET" && parts[1] === "me" && parts.length === 2) {
    var me = tokenUser(req);
    if (me) { sendJson(res, 200, { ok: true, user: me }); } else { sendJson(res, 401, { ok: false }); }
    return;
  }

  // POST /api/setup  (public, first-run ONLY) — create settings + admin + samples
  if (method === "POST" && parts[1] === "setup" && parts.length === 2) {
    if (store.anyCashier()) { sendJson(res, 403, { ok: false, error: "Already set up." }); return; }
    readBody(req, function (body) {
      var v = body && body.value;
      if (!v || typeof v !== "object" || !v.settings || !v.admin || !v.admin.pin) {
        sendJson(res, 400, { ok: false, error: "Invalid setup data." });
        return;
      }
      try {
        // One atomic transaction — no half-created state on failure.
        store.setupFirstRun(v);
        var user = store.verifyLogin(String(v.admin.pin));
        if (!user) { sendJson(res, 500, { ok: false, error: "Setup failed." }); return; }
        sendJson(res, 200, { ok: true, token: issueToken(user), user: user });
      } catch (error) {
        console.error("Setup failed:", error);
        sendJson(res, 500, { ok: false, error: "Setup could not be saved." });
      }
    });
    return;
  }

  // TRIAL/LICENSE GATE. Everything below serves or accepts business data. Once
  // the trial has ended with no valid key, refuse it all (402) so bypassing the
  // front-end does not help — only health/license/activate above stay usable, so
  // the operator can still enter a key to unlock. Licensed installs pass freely.
  if (licenseState().status === "expired") {
    sendJson(res, 402, { ok: false, code: "trial-expired", error: "Your free trial has ended. Enter your Chop Chop POS licence key to continue." });
    return;
  }

  // GET /api/bootstrap  -> all collections keyed by storage key
  if (method === "GET" && parts[1] === "bootstrap") {
    var all = store.getAll();
    if (all && all["gckpos.settings"]) { all["gckpos.settings"] = stripLicenseFields(all["gckpos.settings"]); }
    sendJson(res, 200, { ok: true, data: all });
    return;
  }

  // GET /api/sales
  if (method === "GET" && parts[1] === "sales" && parts.length === 2) {
    sendJson(res, 200, { ok: true, sales: store.getSales() });
    return;
  }

  // POST /api/sales  -> atomic checkout (server assigns the receipt number)
  if (method === "POST" && parts[1] === "sales" && parts.length === 2) {
    if (!requireAuth(req, res)) { return; }
    readBody(req, function (body) {
      if (body.tooBig) { sendJson(res, 413, { ok: false, error: "Payload too large" }); return; }
      if (body.parseError || !body.value || typeof body.value !== "object") {
        sendJson(res, 400, { ok: false, error: "Invalid sale" });
        return;
      }
      try {
        var result = store.completeSale(body.value, new Date());
        sendJson(res, 201, { ok: true, sale: result.sale, inventory: result.inventory });
      } catch (error) {
        sendJson(res, 500, { ok: false, error: "Could not save the sale: " + error.message });
      }
    });
    return;
  }

  // GET/PUT /api/settings
  if (parts[1] === "settings" && parts.length === 2) {
    if (method === "GET") { sendJson(res, 200, { ok: true, settings: stripLicenseFields(store.getSettings()) }); return; }
    if (method === "PUT") {
      if (!requireAuth(req, res)) { return; }
      readBody(req, function (body) {
        if (body.parseError || !body.value || typeof body.value !== "object" || Array.isArray(body.value)) {
          sendJson(res, 400, { ok: false, error: "Invalid settings" });
          return;
        }
        // Keep the server's own licence fields; never take them from the client.
        var incoming = body.value;
        var current = store.getSettings() || {};
        LICENSE_FIELDS.forEach(function (k) {
          if (current[k] !== undefined) { incoming[k] = current[k]; } else { delete incoming[k]; }
        });
        store.saveSettings(incoming);
        sendJson(res, 200, { ok: true });
      });
      return;
    }
  }

  // PUT /api/collections/:name  -> replace a whole catalogue collection
  if (method === "PUT" && parts[1] === "collections" && parts.length === 3) {
    if (!requireAuth(req, res)) { return; }
    var name = parts[2];
    readBody(req, function (body) {
      if (body.parseError || body.value === null || body.value === undefined) {
        sendJson(res, 400, { ok: false, error: "Invalid collection payload" });
        return;
      }
      try {
        store.replaceCollection(name, body.value);
        sendJson(res, 200, { ok: true });
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error.message });
      }
    });
    return;
  }

  // GET /api/backup  -> download a gckpos-backup file (includes PIN hashes)
  if (method === "GET" && parts[1] === "backup" && parts.length === 2) {
    if (!requireAuth(req, res)) { return; }
    var backup = store.exportBackup(new Date());
    applyBaseHeaders(res);
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="gckpos-backup.json"'
    });
    res.end(JSON.stringify(backup, null, 2));
    return;
  }

  // POST /api/restore  -> replace ALL data from a gckpos-backup file
  if (method === "POST" && parts[1] === "restore" && parts.length === 2) {
    if (!requireAuth(req, res)) { return; }
    readBody(req, function (body) {
      if (body.tooBig) { sendJson(res, 413, { ok: false, error: "Backup file too large" }); return; }
      if (body.parseError || !body.value) { sendJson(res, 400, { ok: false, error: "Invalid backup file" }); return; }
      try {
        var result = store.importBackup(body.value);
        sendJson(res, result.ok ? 200 : 400, result);
      } catch (error) {
        console.error("Restore failed:", error && error.stack ? error.stack : error);
        sendJson(res, 500, { ok: false, message: "The backup could not be restored (it may be from an incompatible version)." });
      }
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: "Unknown API route" });
}

// --- server --------------------------------------------------------------
// A single failing request must never take the whole till offline. Any throw
// in a handler is turned into a 500 here, and a last-resort process guard keeps
// the server alive even if something slips past (so the app never suddenly
// reports "could not reach the server").
process.on("uncaughtException", function (err) { console.error("Uncaught:", err && err.stack ? err.stack : err); });
process.on("unhandledRejection", function (err) { console.error("Unhandled rejection:", err); });

var server = http.createServer(function (req, res) {
  var urlPath = req.url || "/";
  try {
    if (urlPath === "/api" || urlPath.indexOf("/api/") === 0) {
      handleApi(req, res, urlPath);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    // The app ships no favicon; answer the browser's automatic request quietly
    // instead of logging a 404.
    if (urlPath === "/favicon.ico") {
      applyBaseHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }
    serveStatic(req, res, urlPath);
  } catch (error) {
    console.error("Request failed:", urlPath, error && error.stack ? error.stack : error);
    try { sendJson(res, 500, { ok: false, error: "The server hit an unexpected error." }); }
    catch (e) { try { res.end(); } catch (e2) { /* nothing more we can do */ } }
  }
});

function announce(port) {
  console.log("Gold Coast Kenkey POS server running.");
  console.log("  On this computer:   http://localhost:" + port);
  if (LAN_ENABLED) {
    var nets = require("node:os").networkInterfaces();
    var lan = null;
    Object.keys(nets).forEach(function (iface) {
      nets[iface].forEach(function (net) {
        if (net.family === "IPv4" && !net.internal && !lan) { lan = net.address; }
      });
    });
    if (lan) { console.log("  On phones (Wi-Fi):  http://" + lan + ":" + port); }
    console.log("  NOTE: network access is ON and the API has no login yet —");
    console.log("        only run this on a trusted private Wi-Fi.");
  } else {
    console.log("  (Local only. For phones on the same Wi-Fi: $env:GCKPOS_HOST='0.0.0.0'; npm start)");
  }
  console.log("  Database file:      " + DB_FILE);
}

// Start on PORT; if it is already taken (e.g. another dev server), quietly try
// the next port up instead of crashing, so it never clashes with other apps.
// Each attempt attaches exactly one 'error' and one 'listening' handler and
// removes its counterpart, so a failed bind never leaves a stale callback that
// would announce the wrong port.
function startServer(port, triesLeft) {
  function onError(err) {
    server.removeListener("listening", onListening);
    if (err.code === "EADDRINUSE" && triesLeft > 0) {
      console.log("Port " + port + " is in use, trying " + (port + 1) + "...");
      startServer(port + 1, triesLeft - 1);
    } else if (err.code === "EADDRINUSE") {
      console.error("Could not find a free port near " + PORT + ".");
      console.error("Pick one yourself, e.g.  $env:PORT=5050; npm start");
      process.exit(1);
    } else {
      throw err;
    }
  }
  function onListening() {
    server.removeListener("error", onError);
    announce(port);
  }
  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(port, HOST);
}

startServer(PORT, MAX_PORT_TRIES);

// Re-check the online licence periodically so a revoked licence, or one moved to
// another PC, locks this till out even if it never restarts. Offline failures
// are tolerated (the signed licence keeps working); only an explicit revoke /
// 403-replaced flips the local state. Best-effort — never throws.
function licenseHeartbeat() {
  try {
    if (gambot.loadCache(DATA_DIR)) { gambot.check(DATA_DIR).catch(function () {}); }
  } catch (e) { /* ignore */ }
}
setTimeout(licenseHeartbeat, 20 * 1000);
setInterval(licenseHeartbeat, 6 * 60 * 60 * 1000);
