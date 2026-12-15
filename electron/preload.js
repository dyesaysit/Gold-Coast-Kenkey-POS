/*
 * electron/preload.js
 * Intentionally minimal. The window loads the normal web app, which talks to its
 * own local server over HTTP — it needs no privileged Electron APIs. This file
 * exists so contextIsolation stays on with nodeIntegration off (the secure
 * default), and gives a place to expose a narrow bridge later if needed.
 */
"use strict";

var electron = require("electron");

// Narrow, safe bridge: let the page open an EXTERNAL http(s) url in the user's
// system browser (used for the Mobile Money payment page). Nothing else is
// exposed. The main process validates the URL before opening.
electron.contextBridge.exposeInMainWorld("chopchop", {
  openExternal: function (url) {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      electron.ipcRenderer.send("open-external", url);
    }
  },
  // Turn Wi-Fi/LAN access (phones & other PCs) on or off from Settings. The main
  // process rebinds the server; resolves to { ok, enabled } once it is healthy.
  setPhoneAccess: function (enabled) {
    return electron.ipcRenderer.invoke("set-phone-access", enabled === true);
  },
  // Open the big scannable QR window for the current Wi-Fi address.
  showPhoneQR: function () {
    electron.ipcRenderer.send("show-phone-qr");
  }
});
