/* Reconnect USB: for KlipPocket (Klipper on this phone, board on the USB OTG cable). When Klipper can't get the
   board's identify_response ("Timeout on connect", "Serial connection closed"), it's usually the USB side that
   stalled. KlipPocket's web service has /beam/arduino_reset?serial=<path>: it closes the board's USB port and opens
   it again (resetting the USB-serial chip, then DTR). After that, a firmware restart makes Klipper connect afresh.
   Auto: while Klipper hasn't come up for "Auto USB reconnect" seconds, this runs by itself (3 tries in a row). */
"use strict";

const UsbReset = {
  TRIES: 3,
  SETTLE_MS: 2000, // KlipPocket reopens the port 100 ms after closing it; an AVR's bootloader then runs about a second
  busy: false,
  tries: 0,        // automatic tries since Klipper was last ready
  since: null,     // when Klipper was last seen not ready (ms), for the automatic timeout
  seq: 0,
  waiting: {},

  /** klippy's [mcu] serial path: from Klipper's config, else the one seen last time. */
  async serialPath(app) {
    try {
      const r = await app.mr.call("printer.objects.query", { objects: { configfile: ["settings"] } });
      const s = r.status.configfile.settings.mcu.serial;
      if (s) { Settings.set("usb_serial_path", s); return s; }
    } catch (e) { /* Klipper not far enough along to answer */ }
    return Settings.get("usb_serial_path") || "";
  },

  /** GET the reset endpoint: natively on Android (KlipPocket only answers this phone, and file:// can't fetch it);
   *  in a browser (testing against the mock server), on the Moonraker address. Resolves {port, code, body}. */
  request(app, serial) {
    if (window.PSBridge && PSBridge.usbReset) {
      return new Promise((resolve) => {
        const id = ++this.seq;
        const t = setTimeout(() => { delete this.waiting[id]; resolve({ port: 0, code: 0, body: "No answer" }); }, 15000);
        this.waiting[id] = (port, code, body) => { clearTimeout(t); resolve({ port, code, body }); };
        PSBridge.usbReset(id, serial);
      });
    }
    return fetch(`${app.mr.httpBase()}/beam/arduino_reset?serial=${encodeURIComponent(serial)}`, { cache: "no-store" })
      .then(async (r) => ({ port: parseInt(app.mr.port(), 10), code: r.status, body: await r.text() }))
      .catch((e) => ({ port: 0, code: 0, body: e.message || String(e) }));
  },

  /** A 2xx answer is a success unless its body says otherwise: JSON with ok/success false or an "error" field,
   *  or plain text starting with error/fail. (KlipPocket's exact answer isn't documented; an empty or HTML page is fine.) */
  saysFailed(body) {
    const t = String(body || "").trim();
    try {
      const j = JSON.parse(t);
      if (j && typeof j === "object") return j.ok === false || j.success === false || !!j.error;
    } catch (e) { /* not JSON */ }
    return /^(error|fail)/i.test(t);
  },

  /** Reconnect the board's USB, then firmware-restart Klipper. auto: started by the timeout, not a tap. */
  async run(app, auto) {
    if (this.busy) return;
    this.busy = true;
    if (!auto) this.tries = 0; // a tap starts the automatic tries over
    const say = (t, s) => { ErrorLog.add("usb", t); app.popup(t, s || 2); };
    try {
      const serial = await this.serialPath(app);
      if (!serial) { say("Reconnect USB: no [mcu] serial path in Klipper's config yet", 3); return; }
      app.popup(`${auto ? "Klipper didn't come up: r" : "R"}econnecting USB...`, 1);
      const r = await this.request(app, serial);
      if (!r.port) { say(`Reconnect USB: KlipPocket's web service didn't answer (${r.body}). Is KlipPocket running on this phone?`, 3); return; }
      const quoted = r.body.trim() ? `"${r.body.trim().slice(0, 80)}"` : "(empty)";
      if (r.code < 200 || r.code > 299 || this.saysFailed(r.body)) {
        say(`Reconnect USB failed: KlipPocket answered HTTP ${r.code} ${quoted} on port ${r.port}`, 3);
        return;
      }
      ErrorLog.add("usb", `USB reconnected (${serial.split("/").pop()}, port ${r.port}, answer ${quoted})${auto ? `, auto try ${this.tries}` : ""}`);
      await new Promise((res) => setTimeout(res, this.SETTLE_MS));
      await app.mr.call("printer.firmware_restart").catch(() => {});
      app.popup("USB reconnected, restarting firmware", 1);
    } finally {
      this.busy = false;
      this.since = Date.now(); // the timeout starts over
      if (app.current() && app.current().name === "splash_screen") app.current().panel.showButtons();
    }
  },

  /** Called while Klipper isn't ready (state polled every few seconds). Returns a line for the splash screen. */
  tick(app, state, msg) {
    const after = parseInt(Settings.get("usb_reconnect_after"), 10) || 0;
    if (state === "ready") { this.tries = 0; this.since = null; return ""; }
    if (this.since === null) this.since = Date.now();
    // only for a board that isn't talking: still starting up, or an error about the connection
    const comms = state === "startup" || /unable to connect|timeout on connect|serial connection closed|identify|lost communication|mcu '/i.test(msg || "");
    if (!after || !comms || !app.serverInfo || !app.serverInfo.klippy_connected) return "";
    if (this.tries >= this.TRIES) return `Auto USB reconnect stopped after ${this.TRIES} tries. Tap Reconnect USB to try again.`;
    if (this.busy) return "Reconnecting USB...";
    const left = Math.ceil((this.since + after * 1000 - Date.now()) / 1000);
    if (left <= 0) { this.tries++; this.run(app, true); return "Reconnecting USB..."; }
    return `Auto USB reconnect in ${left} s (try ${this.tries + 1} of ${this.TRIES})`;
  },
};
window.__psusb = (id, port, code, body) => { const f = UsbReset.waiting[id]; delete UsbReset.waiting[id]; if (f) f(port, code, body); };
