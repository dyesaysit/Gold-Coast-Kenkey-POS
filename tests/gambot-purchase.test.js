"use strict";
// Tests gambot-license purchaseStart/purchaseStatus against a mock of the final
// contract: start -> purchaseId+paymentUrl (pollToken kept server-side), status
// pending then paid (returns licenseKey), and the local purchase record clears.
var http = require("node:http");
var crypto = require("node:crypto");
var fs = require("node:fs");
var os = require("node:os");
var path = require("node:path");

var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "purch-"));
var DATA = path.join(TMP, "data"); fs.mkdirSync(DATA, { recursive: true });
var kp = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
var PUB = kp.publicKey.export({ type: "spki", format: "pem" });
var state = { paid: false, purchaseId: "pur_1", pollToken: "tok_secret", key: "GPOS-NEWK-NEWK-NEWK" };
function body(req){ return new Promise(function(r){ var d=""; req.on("data",function(c){d+=c;}); req.on("end",function(){ r(d); }); }); }

var mock = http.createServer(async function (req, res) {
  var raw = await body(req); var b = {}; try { b = JSON.parse(raw); } catch(e){}
  res.setHeader("content-type","application/json");
  if (req.url === "/api/license/purchase/start") {
    if (b.product !== "chopchop_pos") { res.writeHead(404); return res.end('{"ok":false,"code":"UNKNOWN_PRODUCT"}'); }
    if (!b.contact_email) { res.writeHead(400); return res.end('{"ok":false,"code":"DETAILS_REQUIRED"}'); }
    res.writeHead(200); return res.end(JSON.stringify({ ok:true, purchaseId:state.purchaseId, pollToken:state.pollToken, paymentUrl:"https://pay.example/"+state.purchaseId, amount:5000, currency:"GMD" }));
  }
  if (req.url === "/api/license/purchase/status") {
    if (b.purchaseId !== state.purchaseId || b.pollToken !== state.pollToken) { res.writeHead(404); return res.end('{"ok":false,"code":"PURCHASE_NOT_FOUND"}'); }
    res.writeHead(200); return res.end(JSON.stringify({ ok:true, status: state.paid ? "paid" : "pending", licenseKey: state.paid ? state.key : undefined }));
  }
  res.writeHead(404); res.end('{"ok":false}');
});

var failed = 0;
function ok(c,m){ if(!c){failed++;console.log("FAIL "+m);}else{console.log("ok   "+m);} }

mock.listen(0, async function () {
  process.env.GAMBOT_BASE_URL = "http://127.0.0.1:" + mock.address().port;
  process.env.GAMBOT_PUBLIC_KEY_PEM = PUB;
  process.env.CHOPCHOP_IDENTITY_DIR = path.join(TMP, "ident");
  var gl = require("../server/gambot-license.js");

  var start = await gl.purchaseStart(DATA, { businessName:"Diner", contactEmail:"a@b.com", contactName:"A" });
  ok(start.ok && start.purchaseId === "pur_1" && /pay.example/.test(start.paymentUrl), "start -> purchaseId + paymentUrl");
  ok(start.pollToken === undefined, "start does NOT leak pollToken to caller");
  ok(gl.pendingPurchaseId(DATA) === "pur_1", "pending purchase recorded locally");

  var s1 = await gl.purchaseStatus(DATA, "pur_1");
  ok(s1.ok && s1.status === "pending", "status pending before payment");

  state.paid = true;
  var s2 = await gl.purchaseStatus(DATA, "pur_1");
  ok(s2.ok && s2.status === "paid" && s2.licenseKey === state.key, "status paid -> returns licence key");
  ok(gl.pendingPurchaseId(DATA) === null, "local purchase cleared after paid");

  var noEmail = await gl.purchaseStart(DATA, { businessName:"Diner" });
  ok(!noEmail.ok && /name and email/i.test(noEmail.message), "missing email -> friendly DETAILS_REQUIRED");

  mock.close();
  try { fs.rmSync(TMP, { recursive:true, force:true }); } catch(e){}
  if (failed) { console.log(failed + " FAILED"); process.exit(1); }
  console.log("All purchase tests passed.");
});
