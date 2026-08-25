/*
 * server/license.js
 * Server-side trial + license enforcement for the desktop app.
 *
 * The trial clock is anchored in an HMAC-signed marker stored OUTSIDE the app's
 * data directory (in the user's home folder), so clearing app data, restoring a
 * backup, or reinstalling does not reset it. The signature makes hand-editing
 * the dates detectable, and a clock that jumps backwards is treated as tampering.
 * When the trial has ended and no valid key is on file, server.js refuses to
 * serve business data — so bypassing the front-end does not help. The only way
 * forward is entering a valid license key, which a paying customer has.
 *
 * This is a strong deterrent for a non-technical reseller/business, not absolute
 * DRM: the code runs on the customer's machine, so a determined engineer could
 * still patch it. Truly unbreakable enforcement needs online activation, which
 * this product intentionally avoids.
 */
"use strict";

var crypto = require("node:crypto");
var fs = require("node:fs");
var path = require("node:path");
var os = require("node:os");

// Signing secret for the on-disk anchor. Obfuscates casual edits; it is not a
// server-held secret (the app ships to the client), so treat it as a deterrent.
var SECRET = "ccp-9f13a7e2-trial-anchor-v1";
var TRIAL_DAYS = 30;
var DAY = 24 * 60 * 60 * 1000;

// Same valid-key hashes as the client (js/services/license-service.js). Keeping
// the check on the server too means an unlocked front-end still can't fake it.
var VALID_HASHES = [
  "03ac363a2239fad8",
  "d651db85c1c64add",
  "2c63816bc47e863b",
  "7589537e531990b4",
  "59bac3942d234f7e"
];

function normalize(key) {
  return String(key || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function fnv1a(str) {
  var h = 0x811c9dc5 >>> 0;
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ("00000000" + h.toString(16)).slice(-8);
}
function hashKey(key) {
  var n = normalize(key);
  var reversed = n.split("").reverse().join("");
  return fnv1a(n) + fnv1a(reversed);
}
function isValidKey(key) {
  var n = normalize(key);
  if (n.length < 8) { return false; }
  return VALID_HASHES.indexOf(hashKey(key)) !== -1;
}

// The anchor lives in the user's home, not the app data dir, so it survives an
// app-data wipe / reinstall. An override is allowed only for tests.
function anchorPath() {
  if (process.env.GCKPOS_LICENSE_ANCHOR) { return process.env.GCKPOS_LICENSE_ANCHOR; }
  return path.join(os.homedir(), ".chopchop", "device.dat");
}
function sign(payload) {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("hex");
}
function readAnchor() {
  try {
    var raw = fs.readFileSync(anchorPath(), "utf8").trim();
    var parts = raw.split("|");
    if (parts.length !== 3) { return { tampered: true }; }
    var body = parts[0] + "|" + parts[1];
    if (sign(body) !== parts[2]) { return { tampered: true }; }
    return { firstRunMs: Number(parts[0]), lastSeenMs: Number(parts[1]) };
  } catch (e) {
    return null; // missing
  }
}
function writeAnchor(firstRunMs, lastSeenMs) {
  try {
    fs.mkdirSync(path.dirname(anchorPath()), { recursive: true });
    var body = firstRunMs + "|" + lastSeenMs;
    fs.writeFileSync(anchorPath(), body + "|" + sign(body));
  } catch (e) { /* best effort */ }
}

// Ensure the anchor exists and advance its last-seen time; report tampering if
// the signature is bad or the clock moved backwards past a day of slack.
function touchAnchor() {
  var now = Date.now();
  var a = readAnchor();
  if (!a) { writeAnchor(now, now); return { firstRunMs: now, lastSeenMs: now, tampered: false }; }
  if (a.tampered) { return { tampered: true }; }
  var tampered = now < (a.lastSeenMs - DAY);
  var lastSeen = Math.max(a.lastSeenMs, now);
  // Persist the advancing clock at most once a minute to avoid churning the disk
  // on every request (status() runs on each gated call).
  if (lastSeen > a.lastSeenMs + 60 * 1000) { writeAnchor(a.firstRunMs, lastSeen); }
  return { firstRunMs: a.firstRunMs, lastSeenMs: lastSeen, tampered: tampered };
}

// Overall status given the license key currently stored in settings.
function status(licenseKey) {
  if (licenseKey && isValidKey(licenseKey)) { return { status: "licensed", daysLeft: null }; }
  var a = touchAnchor();
  if (a.tampered) { return { status: "expired", daysLeft: 0, tampered: true }; }
  var now = Date.now();
  var end = a.firstRunMs + TRIAL_DAYS * DAY;
  var daysLeft = Math.max(0, Math.ceil((end - now) / DAY));
  return { status: end <= now ? "expired" : "trial", daysLeft: daysLeft, tampered: false };
}

module.exports = {
  status: status,
  isValid: isValidKey,
  normalize: normalize,
  TRIAL_DAYS: TRIAL_DAYS
};
