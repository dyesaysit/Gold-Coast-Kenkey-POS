"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var context = { window: { GCK: {} }, Math: Math, String: String, Array: Array };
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

if (failed) { console.log(failed + " license test(s) FAILED"); process.exit(1); }
console.log("All license tests passed.");
