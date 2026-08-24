"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var context = {
  window: { GCK: {} },
  console: { warn: function () {}, error: function () {} },
  JSON: JSON, Math: Math, Number: Number, Object: Object, Array: Array, String: String, isFinite: isFinite
};
vm.createContext(context);
["js/utils/money.js", "js/utils/pricing.js"].forEach(function (rel) {
  var f = path.join(__dirname, "..", rel);
  vm.runInContext(fs.readFileSync(f, "utf8"), context, { filename: f });
});
var pricing = context.window.GCK.pricing;

var failed = 0;
function eq(actual, expected, message) {
  if (actual !== expected) { failed++; console.log("FAIL " + message + ": expected " + expected + ", got " + actual); }
  else { console.log("ok   " + message); }
}

// Gambia: single 15% exclusive on GH100 -> tax 15, total base 100
var g = pricing.calculateTax(100, [{ name: "VAT", rate: 15 }], false);
eq(g.taxTotal, 15, "Gambia 15% exclusive tax");
eq(g.base, 100, "Gambia base unchanged (exclusive)");
eq(g.lines.length, 1, "Gambia one line");

// Ghana 2026: VAT15 + NHIL2.5 + GETFund2.5 exclusive on 100 -> 20 total
var gh = pricing.calculateTax(100, [{ name: "VAT", rate: 15 }, { name: "NHIL", rate: 2.5 }, { name: "GETFund", rate: 2.5 }], false);
eq(gh.taxTotal, 20, "Ghana 20% exclusive total");
eq(gh.lines[0].amount, 15, "Ghana VAT line 15");
eq(gh.lines[1].amount, 2.5, "Ghana NHIL line 2.5");
eq(gh.lines[2].amount, 2.5, "Ghana GETFund line 2.5");
// lines sum to taxTotal
eq(gh.lines.reduce(function (s, l) { return s + l.amount; }, 0), gh.taxTotal, "Ghana lines sum to total");

// Ghana 2026 inclusive on 120 shelf price -> base 100, tax 20
var inc = pricing.calculateTax(120, [{ name: "VAT", rate: 15 }, { name: "NHIL", rate: 2.5 }, { name: "GETFund", rate: 2.5 }], true);
eq(inc.base, 100, "Ghana inclusive base backed out to 100");
eq(inc.taxTotal, 20, "Ghana inclusive tax 20");
eq(inc.base + inc.taxTotal, 120, "Ghana inclusive base+tax = shelf price");

// Ghana on GH25: total must be a clean 5.00 (20%), last line absorbs remainder
var gh25 = pricing.calculateTax(25, [{ name: "VAT", rate: 15 }, { name: "NHIL", rate: 2.5 }, { name: "GETFund", rate: 2.5 }], false);
eq(gh25.taxTotal, 5, "Ghana GH25 tax total clean 5.00");
eq(gh25.lines[0].amount, 3.75, "Ghana GH25 VAT 3.75");
eq(gh25.lines[1].amount, 0.63, "Ghana GH25 NHIL 0.63");
eq(gh25.lines[2].amount, 0.62, "Ghana GH25 GETFund absorbs remainder 0.62");
eq(gh25.lines.reduce(function (s, l) { return s + l.amount; }, 0), 5, "Ghana GH25 lines sum to 5.00");

// Disabled / empty components -> zero tax
var z = pricing.calculateTax(100, [], false);
eq(z.taxTotal, 0, "No components -> zero tax");
eq(z.lines.length, 0, "No components -> no lines");

// Inactive component is dropped
var act = pricing.calculateTax(100, [{ name: "VAT", rate: 15, active: false }], false);
eq(act.taxTotal, 0, "Inactive component dropped");

if (failed) { console.log(failed + " tax test(s) FAILED"); process.exit(1); }
console.log("All pricing tax tests passed.");
