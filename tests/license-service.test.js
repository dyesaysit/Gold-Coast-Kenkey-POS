"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var context = { window: { GCK: {} }, Math: Math, String: String, Array: Array, Date: Date, isFinite: isFinite };
vm.createContext(context);
var f = path.join(__dirname, "..", "js/services/license-service.js");
vm.runInContext(fs.readFileSync(f, "utf8"), context, { filename: f });
var license = context.window.GCK.license;

var failed = 0;
function ok(cond, message) {
  if (!cond) { failed++; console.log("FAIL " + message); } else { console.log("ok   " + message); }
}

// Every issued key is accepted, in any case and with or without separators.
["CCP7K-3M9QX-R2WFD-H8N6T", "CCPX4-9GVB2-J7KMR-T3W8Q", "CCP2H-6NDF9-Q4XVK-R7M3B",
 "CCP9T-4KWX7-M2GHD-N6QF8", "CCP5R-8JQM3-X9WDK-H4T2N"].forEach(function (k) {
  ok(license.isValid(k), "accepts " + k);
  ok(license.isValid(k.toLowerCase()), "accepts lowercase " + k);
  ok(license.isValid(k.replace(/-/g, " ")), "accepts spaced " + k);
});

// Junk is rejected.
["", "WRONG", "CCP00-00000-00000-00000", "1234", "CCP7K-3M9QX-R2WFD-H8N6X"].forEach(function (k) {
  ok(!license.isValid(k), "rejects \"" + k + "\"");
});

// --- 30-day trial math ---
var DAY = 24 * 60 * 60 * 1000;
function iso(ms) { return new Date(ms).toISOString(); }
var t0 = Date.parse("2026-08-01T09:00:00.000Z");

// Fresh trial: 30 days left, not expired.
var fresh = license.trialInfo(iso(t0), iso(t0), iso(t0));
ok(fresh.valid && !fresh.expired && fresh.daysLeft === 30, "fresh trial has 30 days left");

// 10 days in: ~20 left, still active.
var mid = license.trialInfo(iso(t0), iso(t0 + 10 * DAY), iso(t0 + 10 * DAY));
ok(!mid.expired && mid.daysLeft === 20, "day 10 -> 20 days left, active");

// Past 30 days: expired.
var over = license.trialInfo(iso(t0), iso(t0 + 31 * DAY), iso(t0 + 31 * DAY));
ok(over.expired && over.daysLeft === 0, "day 31 -> expired");

// Exactly at 30 days: expired (trial is 30 days, not 31).
var edge = license.trialInfo(iso(t0), iso(t0 + 30 * DAY), iso(t0 + 30 * DAY));
ok(edge.expired, "day 30 boundary -> expired");

// Clock rolled back well before last-seen -> treated as expired (anti-tamper).
var rolled = license.trialInfo(iso(t0), iso(t0 + 2 * DAY), iso(t0 + 20 * DAY));
ok(rolled.tampered && rolled.expired, "clock rollback -> tampered + expired");

// Junk start date -> invalid, expired.
var bad = license.trialInfo("not-a-date", iso(t0), iso(t0));
ok(!bad.valid && bad.expired, "invalid start date -> expired");

if (failed) { console.log(failed + " license test(s) FAILED"); process.exit(1); }
console.log("All license tests passed.");
