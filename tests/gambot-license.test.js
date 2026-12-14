"use strict";
/*
 * Integration test for server/gambot-license.js against an inline mock that
 * implements GamBot's documented contract (RSA-signed licences, HMAC-signed
 * check, one-device bind, self-service move with a 14-day limit). Proves the
 * POS side before wiring it into the server and before real E2E.
 */
var http = require("node:http");
var crypto = require("node:crypto");
var fs = require("node:fs");
var os = require("node:os");
var path = require("node:path");

var TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gambot-test-"));
var DEV_A = path.join(TMP, "devA");
var DEV_B = path.join(TMP, "devB");
var DATA = path.join(TMP, "data");
fs.mkdirSync(DATA, { recursive: true });

// --- mock GamBot ---------------------------------------------------------
var keypair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
var PUB_PEM = keypair.publicKey.export({ type: "spki", format: "pem" });
var KEY = "GPOS-TEST-TEST-TEST";
var state = { boundPublicId: null, deviceId: null, deviceSecret: null, lastMoveAt: 0 };
var MOVE_WINDOW = 14 * 86400000;

function sign(payload) { return crypto.sign("RSA-SHA256", Buffer.from(JSON.stringify(payload)), keypair.privateKey).toString("base64"); }
function issue(publicId) {
  state.boundPublicId = publicId;
  state.deviceId = crypto.randomUUID();
  state.deviceSecret = crypto.randomBytes(24).toString("hex");
  var payload = {
    product: "chopchop_pos", product_name: "Chop Chop POS License", license_id: "lic_1", client_id: "cli_1",
    business_name: "Test Diner", device_id: state.deviceId, device_public_id: publicId, allowed_devices: [publicId],
    edition: "Restaurant", license_type: "Lifetime Local", license_tier: "one_time_local", plan: "local_only",
    expires_at: null, grace_until: null, features: { local_sales: true, local_backup: true }, status: "active",
    activation_code: KEY, issued_at: new Date().toISOString()
  };
  return { ok: true, license: { payload: payload, signature: sign(payload), format: "gambot-license-v1" },
    deviceCredentials: { deviceId: state.deviceId, deviceSecret: state.deviceSecret } };
}
function body(req) { return new Promise(function (r) { var d = ""; req.on("data", function (c) { d += c; }); req.on("end", function () { r(d); }); }); }
function send(res, code, obj) { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); }

var server = http.createServer(async function (req, res) {
  var raw = await body(req);
  var b = {}; try { b = JSON.parse(raw); } catch (e) {}
  if (req.url === "/api/license/activate") {
    if (b.product !== "chopchop_pos") { return send(res, 409, { ok: false, code: "LICENSE_WRONG_PRODUCT" }); }
    if (b.license_key !== KEY) { return send(res, 400, { ok: false, error: "unknown key" }); }
    if (state.boundPublicId && state.boundPublicId !== b.device_public_id) { return send(res, 409, { ok: false, code: "LICENSE_BOUND_ELSEWHERE" }); }
    return send(res, 200, issue(b.device_public_id));
  }
  if (req.url === "/api/license/move") {
    if (b.license_key !== KEY) { return send(res, 404, { ok: false, code: "LICENSE_NOT_FOUND" }); }
    if (!state.boundPublicId) { return send(res, 409, { ok: false, code: "LICENSE_NOT_ACTIVATED" }); }
    if (state.boundPublicId === b.device_public_id) { return send(res, 409, { ok: false, code: "LICENSE_SAME_DEVICE" }); }
    if (Date.now() - state.lastMoveAt < MOVE_WINDOW) { return send(res, 429, { ok: false, code: "LICENSE_MOVE_TOO_SOON", nextMoveAllowedAt: new Date(state.lastMoveAt + MOVE_WINDOW).toISOString() }); }
    state.lastMoveAt = Date.now();
    var out = issue(b.device_public_id); out.nextMoveAllowedAt = new Date(state.lastMoveAt + MOVE_WINDOW).toISOString();
    return send(res, 200, out);
  }
  if (req.url === "/api/license/check") {
    var devId = req.headers["x-device-id"];
    if (devId !== state.deviceId) { return send(res, 403, { ok: false, error: "replaced" }); } // old PC after a move
    var signing = ["POST", "/api/license/check", req.headers["x-timestamp"], req.headers["x-nonce"], crypto.createHash("sha256").update(raw).digest("hex")].join("\n");
    var expect = crypto.createHmac("sha256", crypto.createHash("sha256").update(state.deviceSecret).digest("hex")).update(signing).digest("hex");
    if (expect !== req.headers["x-signature"]) { return send(res, 401, { ok: false, error: "bad signature" }); }
    return send(res, 200, { ok: true, status: "active", inGrace: false, graceDaysRemaining: 0 });
  }
  send(res, 404, { ok: false });
});

var failed = 0;
function ok(cond, msg) { if (!cond) { failed++; console.log("FAIL " + msg); } else { console.log("ok   " + msg); } }

server.listen(0, async function () {
  process.env.GAMBOT_BASE_URL = "http://127.0.0.1:" + server.address().port;
  process.env.GAMBOT_PUBLIC_KEY_PEM = PUB_PEM;
  process.env.CHOPCHOP_IDENTITY_DIR = DEV_A;
  var gl = require("../server/gambot-license.js"); // require AFTER env is set

  // 1. activate on device A
  var a = await gl.activate(DATA, KEY, { businessName: "Test Diner" });
  ok(a.ok && a.license && a.license.status === "licensed", "activate on device A -> licensed");
  ok(a.license.lifetime === true && a.license.edition === "Restaurant", "licence is lifetime, Restaurant edition");
  ok(gl.localStatus(DATA).licensed === true, "localStatus licensed on device A (offline verify)");

  // 2. copy the cache to "device B" (different identity) -> must NOT unlock
  process.env.CHOPCHOP_IDENTITY_DIR = DEV_B;
  ok(gl.localStatus(DATA).licensed === false, "copied cache on a different device -> NOT licensed");

  // 3. activate the same key on device B without moving -> bound elsewhere
  var b2 = await gl.activate(DATA, KEY, {});
  ok(!b2.ok && b2.move === true, "activate on device B -> bound elsewhere, offers move");

  // 4. self-service move to device B
  var mv = await gl.move(DATA, KEY, { businessName: "Test Diner" });
  ok(mv.ok && mv.license.status === "licensed", "move to device B -> licensed");
  ok(gl.localStatus(DATA).licensed === true, "localStatus licensed on device B after move");

  // 5. move again immediately -> rate-limited
  process.env.CHOPCHOP_IDENTITY_DIR = DEV_A; // pretend to move back to A too soon
  var mv2 = await gl.move(DATA, KEY, {});
  ok(!mv2.ok && /again after/i.test(mv2.message), "second move within 14 days -> rate-limited");

  // 6. signed check from the active device (B)
  process.env.CHOPCHOP_IDENTITY_DIR = DEV_B;
  var ch = await gl.check(DATA);
  ok(ch.ok && ch.status === "active", "signed check -> active");

  // 7. wrong key
  var bad = await gl.activate(DATA, "GPOS-XXXX-XXXX-XXXX", {});
  ok(!bad.ok, "unknown key -> rejected");

  server.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  if (failed) { console.log(failed + " test(s) FAILED"); process.exit(1); }
  console.log("All gambot-license tests passed.");
});
