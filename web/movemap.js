/* Rakerscreen Move map: the printer's X/Y travel drawn to scale (front at the bottom), the toolhead's live position
   as a cursor, and tap (or drag) to pick a point, then Go to move there. Opened from the Move panel. */
"use strict";

Panels.move_map = class extends Panel {
  constructor(app, title) {
    super(app, title || "Move map");
    this.target = null; // [x, y] picked, in G-code coordinates
    this.canvas = el("canvas", { class: "mm-canvas" });
    this.info = el("div", { class: "mm-info" });
    this.B = {
      go: Button("arrow-right", "Go", "color3", { lines: 1, onclick: () => this.go() }),
      clear: Button("cancel", "Clear", "color2", { lines: 1, onclick: () => { this.target = null; this.render(); } }),
      home: Button("home", "Home XY", "color4", { lines: 1, onclick: (e, b) => this.gcode("G28 X Y", b) }),
    };
    const box = el("div", { class: "mm-map" }, this.canvas);
    this.el.append(el("div", { class: "mm fill" }, box, el("div", { class: "mm-bar" }, this.info, this.B.home, this.B.clear, this.B.go)));
    // tap or drag on the map picks the point
    const pick = (ev) => {
      const p = this.toBed(ev.offsetX, ev.offsetY);
      if (!p) return;
      this.target = p;
      this.render();
    };
    let down = false;
    this.canvas.addEventListener("pointerdown", (ev) => { down = true; this.canvas.setPointerCapture(ev.pointerId); pick(ev); });
    this.canvas.addEventListener("pointermove", (ev) => { if (down) pick(ev); });
    for (const t of ["pointerup", "pointercancel"]) this.canvas.addEventListener(t, () => { down = false; });
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(box);
    this.render();
  }
  limits(i) { return Panels.move.prototype.axisLimits.call(this, i); }
  homedXY() { const h = this.p.stat("toolhead", "homed_axes") || ""; return h.includes("x") && h.includes("y"); }
  /** Where the toolhead is now, in G-code coordinates. */
  live() {
    const lp = this.p.stat("motion_report", "live_position"), off = this.p.stat("gcode_move", "homing_origin") || [0, 0, 0];
    if (lp) return [lp[0] - (off[0] || 0), lp[1] - (off[1] || 0)];
    const g = this.p.stat("gcode_move", "gcode_position");
    return g ? [g[0], g[1]] : null;
  }
  update(data) {
    if (data.motion_report || data.gcode_move || data.toolhead || data.bed_mesh) {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => { this.raf = null; this.render(); });
    }
  }

  // ------------------------------------------------------------ geometry
  /** Map layout for the current canvas size: bed bounds, scale, offsets and mirroring. */
  geom() {
    const lx = this.limits(0), ly = this.limits(1), W = this.W, H = this.H;
    if (!lx || !ly || !W || !H) return null;
    const pad = 26, sx = lx[1] - lx[0], sy = ly[1] - ly[0];
    const k = Math.min((W - pad * 2) / sx, (H - pad * 2) / sy);
    const w = sx * k, h = sy * k, x0 = (W - w) / 2, y0 = (H - h) / 2;
    return { lx, ly, k, x0, y0, w, h, fx: !!Settings.get("invert_x"), fy: !!Settings.get("invert_y") };
  }
  toPx(g, x, y) {
    const u = (x - g.lx[0]) * g.k, v = (y - g.ly[0]) * g.k;
    return [g.x0 + (g.fx ? g.w - u : u), g.y0 + (g.fy ? v : g.h - v)];
  }
  toBed(px, py) {
    const g = this.geom();
    if (!g) return null;
    let u = px - g.x0, v = py - g.y0;
    if (g.fx) u = g.w - u;
    if (!g.fy) v = g.h - v;
    const c = (a, lo, hi) => Math.round(Math.min(hi, Math.max(lo, a)) * 10) / 10;
    return [c(g.lx[0] + u / g.k, g.lx[0], g.lx[1]), c(g.ly[0] + v / g.k, g.ly[0], g.ly[1])];
  }

  // ------------------------------------------------------------ drawing
  render() {
    const f = (v) => (typeof v === "number" ? v.toFixed(1) : "?");
    const homed = this.homedXY(), at = this.live(), t = this.target;
    this.info.innerHTML = "";
    this.info.append(
      el("div", {}, homed && at ? `Toolhead  X ${f(at[0])}  Y ${f(at[1])}` : "Home X and Y to use the map"),
      el("div", { class: "mm-target" }, t ? `Go to  X ${f(t[0])}  Y ${f(t[1])}` : "Tap the map to pick a point"));
    this.B.go.disabled = !t || !homed;
    this.B.clear.disabled = !t;
    this.draw();
  }
  draw() {
    const c = this.canvas, box = c.parentNode;
    const dpr = window.devicePixelRatio || 1;
    this.W = box.clientWidth; this.H = box.clientHeight;
    if (!this.W || !this.H) return;
    c.width = this.W * dpr; c.height = this.H * dpr; c.style.width = `${this.W}px`; c.style.height = `${this.H}px`;
    const g2 = c.getContext("2d");
    g2.setTransform(dpr, 0, 0, dpr, 0, 0);
    g2.clearRect(0, 0, this.W, this.H);
    const g = this.geom();
    if (!g) { g2.fillStyle = "rgba(255,255,255,.5)"; g2.font = "14px sans-serif"; g2.textAlign = "center"; g2.fillText("No X/Y limits from Klipper", this.W / 2, this.H / 2); return; }
    // bed area and a grid every 10 / 50 mm
    g2.fillStyle = "rgba(255,255,255,.06)"; g2.fillRect(g.x0, g.y0, g.w, g.h);
    const step = (g.lx[1] - g.lx[0]) / 10 > 20 ? 50 : 10;
    g2.lineWidth = 1;
    for (let x = Math.ceil(g.lx[0] / step) * step; x <= g.lx[1]; x += step) {
      const [px] = this.toPx(g, x, g.ly[0]);
      g2.strokeStyle = x === 0 ? "rgba(255,255,255,.35)" : "rgba(255,255,255,.16)";
      g2.beginPath(); g2.moveTo(px + 0.5, g.y0); g2.lineTo(px + 0.5, g.y0 + g.h); g2.stroke();
    }
    for (let y = Math.ceil(g.ly[0] / step) * step; y <= g.ly[1]; y += step) {
      const [, py] = this.toPx(g, g.lx[0], y);
      g2.strokeStyle = y === 0 ? "rgba(255,255,255,.35)" : "rgba(255,255,255,.16)";
      g2.beginPath(); g2.moveTo(g.x0, py + 0.5); g2.lineTo(g.x0 + g.w, py + 0.5); g2.stroke();
    }
    g2.strokeStyle = "rgba(255,255,255,.5)"; g2.strokeRect(g.x0 + 0.5, g.y0 + 0.5, g.w, g.h);
    // the mesh area, if Klipper has one (dashed)
    const mesh = this.p.configSection("bed_mesh"), nums = (s) => String(s || "").split(",").map(parseFloat);
    const mm = this.p.stat("bed_mesh", "mesh_min"), mx = this.p.stat("bed_mesh", "mesh_max");
    let a = mm && mx && (mx[0] - mm[0]) > 0 ? [mm, mx] : mesh.mesh_min && mesh.mesh_max ? [nums(mesh.mesh_min), nums(mesh.mesh_max)] : null;
    if (a && a[0].every(isFinite) && a[1].every(isFinite)) {
      const [p1, p2] = [this.toPx(g, a[0][0], a[0][1]), this.toPx(g, a[1][0], a[1][1])];
      g2.setLineDash([4, 4]); g2.strokeStyle = "rgba(120,200,255,.5)";
      g2.strokeRect(Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]), Math.abs(p2[0] - p1[0]), Math.abs(p2[1] - p1[1]));
      g2.setLineDash([]);
    }
    // axis labels and the front edge
    g2.fillStyle = "rgba(255,255,255,.75)"; g2.font = "13px sans-serif";
    const lbl = (txt, x, y, al) => { g2.textAlign = al; g2.fillText(txt, x, y); };
    const [ax0] = this.toPx(g, g.lx[0], 0), [ax1] = this.toPx(g, g.lx[1], 0);
    lbl(`X ${g.lx[0]}`, ax0, g.y0 + g.h + 14, ax0 < ax1 ? "left" : "right");
    lbl(`${g.lx[1]}`, ax1, g.y0 + g.h + 14, ax0 < ax1 ? "right" : "left");
    const [, ay0] = this.toPx(g, 0, g.ly[0]), [, ay1] = this.toPx(g, 0, g.ly[1]);
    g2.save(); g2.translate(g.x0 - 8, 0); g2.rotate(-Math.PI / 2);
    lbl(`Y ${g.ly[0]}`, -ay0, 0, ay0 > ay1 ? "left" : "right"); lbl(`${g.ly[1]}`, -ay1, 0, ay0 > ay1 ? "right" : "left");
    g2.restore();
    lbl("front", g.x0 + g.w / 2, g.y0 + g.h + 14, "center");
    // where it was asked to go (the last move), the target picked, and the toolhead
    const req = this.p.stat("gcode_move", "gcode_position"), at = this.live(), t = this.target, homed = this.homedXY();
    if (t) {
      const [px, py] = this.toPx(g, t[0], t[1]);
      g2.strokeStyle = "#ffb000"; g2.lineWidth = 2;
      g2.beginPath(); g2.arc(px, py, 9, 0, Math.PI * 2); g2.stroke();
      g2.beginPath(); g2.moveTo(px - 14, py); g2.lineTo(px + 14, py); g2.moveTo(px, py - 14); g2.lineTo(px, py + 14); g2.stroke();
      if (at && homed) {
        const [hx, hy] = this.toPx(g, at[0], at[1]);
        g2.setLineDash([3, 4]); g2.strokeStyle = "rgba(255,176,0,.6)"; g2.lineWidth = 1;
        g2.beginPath(); g2.moveTo(hx, hy); g2.lineTo(px, py); g2.stroke(); g2.setLineDash([]);
      }
    }
    if (!homed) return;
    if (req && at && Math.hypot(req[0] - at[0], req[1] - at[1]) > 0.5) {
      const [rx, ry] = this.toPx(g, req[0], req[1]);
      g2.strokeStyle = "rgba(80,220,120,.7)"; g2.lineWidth = 1.5;
      g2.beginPath(); g2.arc(rx, ry, 6, 0, Math.PI * 2); g2.stroke();
    }
    if (at) {
      const [hx, hy] = this.toPx(g, at[0], at[1]);
      g2.strokeStyle = "rgba(80,220,120,.45)"; g2.lineWidth = 1;
      g2.beginPath(); g2.moveTo(g.x0, hy); g2.lineTo(g.x0 + g.w, hy); g2.moveTo(hx, g.y0); g2.lineTo(hx, g.y0 + g.h); g2.stroke();
      g2.fillStyle = "#50dc78"; g2.beginPath(); g2.arc(hx, hy, 6, 0, Math.PI * 2); g2.fill();
      g2.strokeStyle = "#000"; g2.lineWidth = 1.5; g2.stroke();
    }
  }

  go() {
    if (!this.target || !this.homedXY()) return;
    const [x, y] = this.target;
    const f = Panels.move.prototype.speedFor.call(this, "x");
    const rel = !this.p.stat("gcode_move", "absolute_coordinates");
    this.gcode(`G90\nG0 X${x} Y${y} F${f}${rel ? "\nG91" : ""}`, this.B.go);
    this.target = null;
    this.render();
  }
};
