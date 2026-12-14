/*
 * server/gambot-license.js
 * Online licensing for Chop Chop POS, backed by the GamBot licence service
 * (https://pos.gambotai.com). Replaces the old shared-keys scheme with
 * per-customer online activation. Product id: "chopchop_pos".
 *
 *   - The licence KEY is the credential. Activating binds this device and
 *     returns device credentials (deviceId + deviceSecret) for HMAC-signed
 *     calls, plus an RSA-signed licence we verify OFFLINE forever.
 *   - "Lifetime Local" (expires_at: null) keeps working with no internet after
 *     one activation. We only call GamBot again to re-check revocation, or to
 *     MOVE the licence to a replacement PC (self-service: same key on a new
 *     machine frees the old one; GamBot rate-limits to once / 14 days).
 *   - The device identity lives in the user's home (not the app data dir), so a
 *     reinstall / data wipe is still the SAME device to GamBot.
 *   - Offline trust requires: valid RSA signature, payload.product ===
 *     "chopchop_pos", AND this device in payload.allowed_devices — so copying
 *     the cached licence to another PC does NOT unlock it.
 */
"use strict";

var crypto = require("node:crypto");
var fs = require("node:fs");
var path = require("node:path");
var os = require("node:os");

// --- configuration (env-overridable for staging / mock testing) ----------
var BASE_URL = (process.env.GAMBOT_BASE_URL || "https://pos.gambotai.com").replace(/\/$/, "");
var APP_VERSION = process.env.CHOPCHOP_VERSION || "2.2.0";
var PRODUCT = "chopchop_pos";

// GamBot production RSA public key — verifies the gambot-license-v1 signature
// offline. Override with GAMBOT_PUBLIC_KEY_PEM for mock/staging testing.
var PRODUCTION_PUBLIC_KEY =
  "-----BEGIN PUBLIC KEY-----\n" +
  "MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAwmTR3e9m/yKvihZYuDP5\n" +
  "xkxSROScK+3SDj6Vye+qRlTpHnisYOD2E/WpfVGXLTwiT8be/FX55HmjLiQnHn75\n" +
  "8LySKRNF9+oe59UC6EUaYjfpNb6Cg46cPpZgWfjJXsrKcOjmMhKND+bG6GwIy3M8\n" +
  "ggbfapdUdACm4yA76f6/Stb02qenTqqVazwViO4SEKpXll2aU4bVipj9kj1EHarZ\n" +
  "SFmNTNt9Siv98JQS+6PEBpgKE84mpy1SLN82lsENNwPga95NjzG6kRK5of5ySBoY\n" +
  "uXlWP3YtqbugsuBsmd4oZpIb0AMcyjsqkp4ehZW43R6foLtjzybxw0PUw3CgAlup\n" +
  "z8OH94AY12TsHTlGGQ5oTN9ACpJxdQ2lSi7NNRlF6t7xpMtOpn41CAxXWlvLjQLG\n" +
  "mg+HqIrdBpPRrgg3cmVzZKd8heBXx+JPnqa/4/NInZPdfWw2NxsAYmeVLTwc7/F+\n" +
  "RND1ntc9xgwD/TMQouHMgMUhWeREhA9FFwgdNHFv/qmngo1Dc+Fyln6BaolVnzcX\n" +
  "GW4Q1nCk3DGwPlc59eVAbBouAdsxy39LOc+SW4pf7Ztk5lSt8QHD0scus5Q819d/\n" +
  "17vun6cuilEBun9uHq1+FaLbLqfh1FtoU7W1Ml8vWsKXYPU1p+tD44OvRURTnd5m\n" +
  "MWGn068gvPf87ZzvJpL8yN8CAwEAAQ==\n" +
  "-----END PUBLIC KEY-----\n";
var PUBLIC_KEY_PEM = process.env.GAMBOT_PUBLIC_KEY_PEM || PRODUCTION_PUBLIC_KEY;

// --- small helpers -------------------------------------------------------
function sha256hex(s) { return crypto.createHash("sha256").update(s).digest("hex"); }
// Identity lives in the user's home. CHOPCHOP_IDENTITY_DIR overrides it for
// automated tests only; it cannot be used to bypass licensing (a forged identity
// just produces a device that isn't in allowed_devices, so it stays unlicensed).
function identityPath() { return path.join(process.env.CHOPCHOP_IDENTITY_DIR || path.join(os.homedir(), ".chopchop"), "device-id.json"); }
function cachePath(dataDir) { return path.join(dataDir, "gambot-license.json"); }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return null; } }
function writeJson(file, obj) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj)); return true; }
  catch (e) { return false; }
}

// --- stable device identity (persisted in the user's home) ---------------
function macList() {
  var out = [];
  try {
    var nets = os.networkInterfaces();
    Object.keys(nets).forEach(function (name) {
      (nets[name] || []).forEach(function (n) {
        if (n && n.mac && n.mac !== "00:00:00:00:00:00" && !n.internal) { out.push(n.mac.toLowerCase()); }
      });
    });
  } catch (e) { /* ignore */ }
  return out.sort();
}
function deviceIdentity() {
  var id = readJson(identityPath());
  if (!id || !id.devicePublicId || !id.salt) {
    id = { devicePublicId: crypto.randomUUID(), salt: crypto.randomBytes(16).toString("hex") };
    writeJson(identityPath(), id);
  }
  var fingerprint = sha256hex([os.hostname(), macList().join(","), id.salt, id.devicePublicId].join("|"));
  return { devicePublicId: id.devicePublicId, fingerprintHash: fingerprint };
}

// --- RSA licence verification (offline) ----------------------------------
// Signature: base64 RSA-SHA256 (PKCS#1 v1.5) over JSON.stringify(payload) with
// the key order exactly as received (we re-stringify the parsed object, which
// preserves insertion order for named keys).
function verifyLicense(license) {
  if (!license || !license.payload || !license.signature || !PUBLIC_KEY_PEM) { return false; }
  try {
    var v = crypto.createVerify("RSA-SHA256");
    v.update(JSON.stringify(license.payload));
    v.end();
    return v.verify(PUBLIC_KEY_PEM, license.signature, "base64");
  } catch (e) { return false; }
}

// --- HMAC request signing (authenticated calls) --------------------------
// signature = hex HMAC-SHA256, key = hex sha256(deviceSecret),
// over "METHOD\nPATH\n<iso-timestamp>\n<nonce>\nsha256hex(rawBody)".
function signedHeaders(method, routePath, rawBody, creds) {
  var ts = new Date().toISOString();
  var nonce = crypto.randomUUID();
  var signingString = [method.toUpperCase(), routePath, ts, nonce, sha256hex(rawBody || "")].join("\n");
  var hmacKey = sha256hex(creds.deviceSecret);
  var signature = crypto.createHmac("sha256", hmacKey).update(signingString).digest("hex");
  return { "content-type": "application/json", "x-device-id": creds.deviceId, "x-timestamp": ts, "x-nonce": nonce, "x-signature": signature };
}

function postJson(routePath, bodyObj, headers) {
  return fetch(BASE_URL + routePath, {
    method: "POST",
    headers: Object.assign({ "content-type": "application/json" }, headers || {}),
    body: JSON.stringify(bodyObj)
  }).then(function (r) {
    return r.text().then(function (t) {
      var json = null; try { json = JSON.parse(t); } catch (e) { json = null; }
      return { httpOk: r.ok, status: r.status, json: json };
    });
  });
}

// --- local cache (device credentials + signed licence) -------------------
function loadCache(dataDir) { return readJson(cachePath(dataDir)) || null; }
function saveCache(dataDir, obj) { return writeJson(cachePath(dataDir), obj); }
function clearCache(dataDir) { try { fs.unlinkSync(cachePath(dataDir)); } catch (e) { /* ignore */ } }

// Turn a verified cache into the status the app/UI consume, enforcing product +
// device binding so a copied cache file cannot unlock another machine.
function statusFromCache(cache) {
  if (!cache || !cache.license || !verifyLicense(cache.license)) { return null; }
  var p = cache.license.payload || {};
  if (p.product !== PRODUCT) { return { status: "invalid" }; }
  var ident = deviceIdentity();
  var allowed = Array.isArray(p.allowed_devices) ? p.allowed_devices : [];
  var boundHere = allowed.indexOf(ident.devicePublicId) !== -1 || p.device_public_id === ident.devicePublicId;
  if (!boundHere) { return { status: "wrong_device" }; }
  if (cache.revoked || p.status === "revoked") { return { status: "revoked", licensedTo: p.business_name || null }; }
  var expiresAt = p.expires_at ? Date.parse(p.expires_at) : null;
  if (expiresAt && !isNaN(expiresAt) && Date.now() > expiresAt + (cache.graceDaysRemaining || 0) * 86400000) {
    return { status: "expired", licensedTo: p.business_name || null };
  }
  return {
    status: "licensed",
    licensedTo: p.business_name || null,
    edition: p.edition || null,
    tier: p.license_tier || null,
    licenseType: p.license_type || null,
    lifetime: !expiresAt,
    expiresAt: p.expires_at || null
  };
}

// Synchronous, offline licence state for the request gate.
function localStatus(dataDir) {
  var s = statusFromCache(loadCache(dataDir));
  if (s && s.status === "licensed") { return Object.assign({ licensed: true }, s); }
  return { licensed: false, detail: s || null };
}

// Shared success handler for activate + move (both return the same shape).
function storeFromResponse(dataDir, json, extra) {
  if (!json || !json.license || !json.deviceCredentials || !verifyLicense(json.license)) {
    return { ok: false, message: "The licence signature could not be verified." };
  }
  var p = json.license.payload || {};
  var cache = {
    deviceId: json.deviceCredentials.deviceId,
    deviceSecret: json.deviceCredentials.deviceSecret,
    licenseId: p.license_id || null,
    license: json.license,
    devicePublicId: deviceIdentity().devicePublicId,
    revoked: false,
    graceDaysRemaining: 0,
    lastCheck: Date.now()
  };
  saveCache(dataDir, cache);
  var out = { ok: true, license: statusFromCache(cache) };
  if (extra && extra.nextMoveAllowedAt) { out.nextMoveAllowedAt = extra.nextMoveAllowedAt; }
  return out;
}

function activationBody(ident, meta) {
  meta = meta || {};
  var body = {
    license_key: String(meta.key || "").trim(),
    product: PRODUCT,
    device_public_id: ident.devicePublicId,
    device_fingerprint_hash: ident.fingerprintHash,
    machine_name: os.hostname(),
    app_version: APP_VERSION,
    business_name: meta.businessName || "",
    contact_name: meta.contactName || meta.businessName || "",
    country_code: meta.countryCode || "GM",
    business_type: meta.businessType || "Restaurant"
  };
  if (meta.contactEmail) { body.contact_email = meta.contactEmail; }
  if (meta.contactPhone) { body.contact_phone = meta.contactPhone; }
  return body;
}

function friendly(json, fallback) {
  var code = json && json.code;
  if (code === "LICENSE_BOUND_ELSEWHERE") { return { message: "This licence is already active on another PC. Use “Move to this PC” to transfer it.", move: true }; }
  if (code === "LICENSE_MOVE_TOO_SOON") { return { message: "This licence was moved recently. You can move it again after " + fmtDate(json.nextMoveAllowedAt) + "." }; }
  if (code === "LICENSE_REVOKED") { return { message: "This licence has been revoked. Contact support." }; }
  if (code === "LICENSE_WRONG_PRODUCT") { return { message: "That key is for a different product, not Chop Chop POS." }; }
  if (code === "LICENSE_NOT_FOUND") { return { message: "That licence key was not found." }; }
  if (code === "DEVICE_IN_USE") { return { message: "That device is already in use on another licence." }; }
  return { message: (json && (json.error || json.message)) || fallback };
}
function fmtDate(iso) { try { return new Date(iso).toLocaleDateString(); } catch (e) { return String(iso); } }

// --- activation ----------------------------------------------------------
function activate(dataDir, key, meta) {
  var ident = deviceIdentity();
  var body = activationBody(ident, Object.assign({ key: key }, meta || {}));
  return postJson("/api/license/activate", body).then(function (r) {
    if (r.httpOk && r.json && r.json.ok) { return storeFromResponse(dataDir, r.json); }
    var f = friendly(r.json, "That licence key could not be activated.");
    return { ok: false, message: f.message, move: !!f.move, code: r.json && r.json.code };
  }).catch(function () {
    return { ok: false, message: "Could not reach the licence server. Check the internet connection and try again." };
  });
}

// --- self-service move to a replacement PC -------------------------------
function move(dataDir, key, meta) {
  var ident = deviceIdentity();
  var body = {
    license_key: String(key || "").trim(),
    product: PRODUCT,
    device_public_id: ident.devicePublicId,
    device_fingerprint_hash: ident.fingerprintHash,
    machine_name: os.hostname(),
    app_version: APP_VERSION
  };
  return postJson("/api/license/move", body).then(function (r) {
    if (r.httpOk && r.json && r.json.ok) {
      return storeFromResponse(dataDir, r.json, { nextMoveAllowedAt: r.json.nextMoveAllowedAt });
    }
    // These mean "this PC isn't the move case" — just activate normally.
    if (r.json && (r.json.code === "LICENSE_SAME_DEVICE" || r.json.code === "LICENSE_NOT_ACTIVATED")) {
      return activate(dataDir, key, meta);
    }
    var f = friendly(r.json, "Could not move the licence to this PC.");
    return { ok: false, message: f.message, code: r.json && r.json.code, nextMoveAllowedAt: r.json && r.json.nextMoveAllowedAt };
  }).catch(function () {
    return { ok: false, message: "Could not reach the licence server to move the licence." };
  });
}

// --- periodic revocation / grace check (authenticated) -------------------
function check(dataDir) {
  var cache = loadCache(dataDir);
  if (!cache || !cache.deviceId || !cache.deviceSecret) { return Promise.resolve({ ok: false, message: "Not activated." }); }
  var routePath = "/api/license/check";
  var bodyObj = { device_id: cache.deviceId, license_id: cache.licenseId };
  var rawBody = JSON.stringify(bodyObj);
  return postJson(routePath, bodyObj, signedHeaders("POST", routePath, rawBody, cache)).then(function (r) {
    // 403 = this device was replaced by a move elsewhere -> lock it out.
    if (r.status === 403) { cache.revoked = true; cache.lastCheck = Date.now(); saveCache(dataDir, cache); return { ok: true, status: "revoked" }; }
    if (r.httpOk && r.json && r.json.ok) {
      cache.revoked = (r.json.status === "revoked");
      cache.graceDaysRemaining = r.json.graceDaysRemaining || 0;
      if (r.json.license && verifyLicense(r.json.license)) { cache.license = r.json.license; }
      cache.lastCheck = Date.now();
      saveCache(dataDir, cache);
      return { ok: true, status: r.json.status, inGrace: !!r.json.inGrace, graceDaysRemaining: cache.graceDaysRemaining };
    }
    return { ok: false, message: "Status check failed.", offlineOk: true };
  }).catch(function () {
    return { ok: false, message: "Offline — using the stored licence.", offlineOk: true };
  });
}

// --- self-serve Mobile Money purchase ------------------------------------
// The licence KEY is issued by GamBot once payment clears. The pollToken is the
// secret that releases the key, so it is kept ONLY on the server (in the data
// dir), never handed to the browser. The client sees just the purchaseId +
// paymentUrl.
function purchasesPath(dataDir) { return path.join(dataDir, "gambot-purchases.json"); }
function loadPurchases(dataDir) { return readJson(purchasesPath(dataDir)) || {}; }
function savePurchases(dataDir, obj) { writeJson(purchasesPath(dataDir), obj); }

function friendlyPurchase(json, fallback) {
  var code = json && json.code;
  if (code === "DETAILS_REQUIRED") { return "Please enter your name and email to continue."; }
  if (code === "COUNTRY_NOT_AVAILABLE") { return "Mobile-money purchase isn't available in your country yet. Contact your vendor for a key."; }
  if (code === "UNKNOWN_PRODUCT") { return "This product is not available for purchase."; }
  if (code === "PAYMENT_UNAVAILABLE") { return "The payment service is temporarily unavailable. Please try again shortly."; }
  return (json && (json.error || json.message)) || fallback;
}

function purchaseStart(dataDir, meta) {
  var ident = deviceIdentity();
  meta = meta || {};
  var body = {
    product: PRODUCT,
    device_public_id: ident.devicePublicId,
    business_name: meta.businessName || "",
    contact_name: meta.contactName || meta.businessName || "",
    contact_email: meta.contactEmail || "",
    country_code: meta.countryCode || "GM"
  };
  if (meta.contactPhone) { body.contact_phone = meta.contactPhone; }
  return postJson("/api/license/purchase/start", body).then(function (r) {
    if (r.httpOk && r.json && r.json.ok && r.json.purchaseId) {
      var p = loadPurchases(dataDir);
      p[r.json.purchaseId] = { pollToken: r.json.pollToken, createdAt: Date.now() };
      savePurchases(dataDir, p);
      return { ok: true, purchaseId: r.json.purchaseId, paymentUrl: r.json.paymentUrl, amount: r.json.amount, currency: r.json.currency };
    }
    return { ok: false, message: friendlyPurchase(r.json, "Could not start the purchase."), code: r.json && r.json.code };
  }).catch(function () {
    return { ok: false, message: "Could not reach the licence server to start the purchase." };
  });
}

// Checks a purchase; on "paid" it activates the returned key on this device.
function purchaseStatus(dataDir, purchaseId) {
  var ident = deviceIdentity();
  var p = loadPurchases(dataDir);
  var entry = p[purchaseId];
  if (!entry) { return Promise.resolve({ ok: false, code: "NO_LOCAL_PURCHASE", message: "No pending purchase on this PC." }); }
  var body = { purchaseId: purchaseId, pollToken: entry.pollToken, device_public_id: ident.devicePublicId };
  return postJson("/api/license/purchase/status", body).then(function (r) {
    if (r.httpOk && r.json && r.json.ok) {
      if (r.json.status === "paid" && r.json.licenseKey) {
        delete p[purchaseId]; savePurchases(dataDir, p);
        return { ok: true, status: "paid", licenseKey: r.json.licenseKey };
      }
      return { ok: true, status: r.json.status };
    }
    if (r.status === 404) { delete p[purchaseId]; savePurchases(dataDir, p); return { ok: false, code: "PURCHASE_NOT_FOUND", message: "That purchase could not be found." }; }
    return { ok: false, message: "Could not check the payment status.", offlineOk: true };
  }).catch(function () {
    return { ok: false, message: "Offline — tap “Check payment” again when you're back online.", offlineOk: true };
  });
}

// Any purchaseId still pending on this PC (so the UI can offer "Check payment"
// after a restart).
function pendingPurchaseId(dataDir) {
  var p = loadPurchases(dataDir);
  var ids = Object.keys(p);
  return ids.length ? ids[ids.length - 1] : null;
}

module.exports = {
  localStatus: localStatus,
  purchaseStart: purchaseStart,
  purchaseStatus: purchaseStatus,
  pendingPurchaseId: pendingPurchaseId,
  statusFromCache: statusFromCache,
  activate: activate,
  move: move,
  check: check,
  verifyLicense: verifyLicense,
  deviceIdentity: deviceIdentity,
  loadCache: loadCache,
  clearCache: clearCache,
  signedHeaders: signedHeaders,
  BASE_URL: BASE_URL,
  PRODUCT: PRODUCT
};
