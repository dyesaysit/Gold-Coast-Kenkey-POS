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

  global.GCK = global.GCK || {};
  global.GCK.license = {
    isValid: isValid,
    normalize: normalize
  };
})(window);
