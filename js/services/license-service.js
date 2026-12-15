/*
 * license-service.js
 * Offline license-key check used during first-time setup.
 *
 * IMPORTANT — what this is and isn't:
 *   This is a DETERRENT so a non-technical buyer cannot simply pass the
 *   installer to another business and have it work. It is validated entirely
 *   on-device (no server call), which the owner asked for. Because the app
 *   ships to the client, this is NOT strong copy protection: a determined
 *   technical user could read or bypass it. We store only HASHES of the valid
 *   keys here, so the actual keys are not visible in the source.
 *
 * Any one of the issued keys works on any install (one key for all the
 * operator's deployments), which is the intended behaviour.
 */
(function (global) {
  "use strict";

  // FNV-1a hash of the normalised key, folded with the hash of its reverse to
  // widen the space and cut collisions. Must match tools/generate the hashes.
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

  function isValid(key) {
    var n = normalize(key);
    if (n.length < 8) { return false; }
    return VALID_HASHES.indexOf(hashKey(key)) !== -1;
  }

  var TRIAL_DAYS = 30;
  var DAY_MS = 24 * 60 * 60 * 1000;

  // Work out where a trial stands, entirely from stored dates (no server).
  // `lastSeenIso` is the newest launch date we recorded; if the current time is
  // meaningfully earlier than that, the clock was moved back, which we treat as
  // expiry so the trial can't be extended by winding the clock.
  function trialInfo(startIso, nowIso, lastSeenIso) {
    var start = Date.parse(startIso);
    var now = Date.parse(nowIso);
    if (!isFinite(start) || !isFinite(now)) { return { valid: false, expired: true, daysLeft: 0, tampered: false }; }
    var lastSeen = lastSeenIso ? Date.parse(lastSeenIso) : start;
    var tampered = isFinite(lastSeen) && now < (lastSeen - DAY_MS);
    var daysLeft = Math.ceil((start + TRIAL_DAYS * DAY_MS - now) / DAY_MS);
    if (daysLeft < 0) { daysLeft = 0; }
    var expired = tampered || (start + TRIAL_DAYS * DAY_MS) <= now;
    return { valid: true, expired: expired, daysLeft: daysLeft, tampered: tampered };
  }

  global.GCK = global.GCK || {};
  global.GCK.license = {
    isValid: isValid,
    normalize: normalize,
    trialInfo: trialInfo,
    TRIAL_DAYS: TRIAL_DAYS
  };
})(window);
