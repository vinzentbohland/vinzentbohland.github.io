// Animated wind particles on a canvas above a MapLibre map (screen space, re-seeded on every move).
// The wind field is interpolated (inverse distance weighting) from scattered points onto a grid.

export class WindParticles {
  constructor(map, { count = 2600, maxAge = 90 } = {}) {
    this.map = map;
    this.count = count;
    this.maxAge = maxAge;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "wind-canvas";
    map.getCanvasContainer().appendChild(this.canvas);
    this.enabled = true;
    // light streaks on the dark map, dark streaks on the light map
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const setInk = () => { this.ink = mq.matches ? "220,235,255" : "23,55,85"; };
    setInk(); mq.addEventListener("change", setInk);
    this.ctx = this.canvas.getContext("2d");
    this.field = null;
    this.particles = [];
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const reset = () => { this.resize(); this.seed(); };
    map.on("moveend", reset); map.on("resize", reset);
    map.on("movestart", () => { this.moving = true; this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); });
    map.on("moveend", () => { this.moving = false; });
    window.addEventListener("resize", reset);
    this.resize();
    requestAnimationFrame(() => this.frame());
  }

  resize() {
    const el = this.map.getContainer(), dpr = window.devicePixelRatio || 1;
    const w = el.clientWidth, h = el.clientHeight;
    this.canvas.width = w * dpr; this.canvas.height = h * dpr;
    this.canvas.style.width = w + "px"; this.canvas.style.height = h + "px";
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = w; this.h = h;
  }

  /** points: [{lat, lon, u, v}] with u (east) and v (north) in m/s */
  setWind(points) {
    const b = { lat0: 53.8, lat1: 58.4, lon0: 6.5, lon1: 16.0, step: 0.1 };
    const nx = Math.round((b.lon1 - b.lon0) / b.step) + 1, ny = Math.round((b.lat1 - b.lat0) / b.step) + 1;
    const U = new Float32Array(nx * ny), Vv = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      const lat = b.lat0 + j * b.step, cl = Math.cos(lat * Math.PI / 180);
      for (let i = 0; i < nx; i++) {
        const lon = b.lon0 + i * b.step;
        let su = 0, sv = 0, sw = 0;
        for (const p of points) {
          const dx = (p.lon - lon) * cl, dy = p.lat - lat;
          const w = 1 / (dx * dx + dy * dy + 0.01) ** 1.5;
          su += w * p.u; sv += w * p.v; sw += w;
        }
        U[j * nx + i] = su / sw; Vv[j * nx + i] = sv / sw;
      }
    }
    this.field = { ...b, nx, ny, U, V: Vv };
    if (!this.particles.length) this.seed();
  }

  sample(lat, lon) {
    const f = this.field;
    const x = (lon - f.lon0) / f.step, y = (lat - f.lat0) / f.step;
    if (x < 0 || y < 0 || x >= f.nx - 1 || y >= f.ny - 1) return null;
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, k = j * f.nx + i;
    const bil = A => A[k] * (1 - fx) * (1 - fy) + A[k + 1] * fx * (1 - fy) + A[k + f.nx] * (1 - fx) * fy + A[k + f.nx + 1] * fx * fy;
    return [bil(f.U), bil(f.V)];
  }

  seed() {
    this.particles = Array.from({ length: this.count }, () => this.newParticle(true));
  }

  newParticle(randomAge) {
    return { x: Math.random() * this.w, y: Math.random() * this.h, age: randomAge ? Math.floor(Math.random() * this.maxAge) : 0 };
  }

  frame() {
    const ctx = this.ctx;
    // close up (3D turbines) the particles would look like rain: only show them at regional scale
    if (!this.enabled || this.moving || this.map.getZoom() > 11.5) { this.ctx.clearRect(0, 0, this.w, this.h); }
    else if (this.field && !this.reduced) {
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = "rgba(0,0,0,0.92)";
      ctx.fillRect(0, 0, this.w, this.h);
      ctx.globalCompositeOperation = "source-over";
      ctx.lineWidth = 1.1;
      const zoom = this.map.getZoom();
      const k = 0.06 * Math.pow(1.6, Math.min(zoom, 11) - 7);
      for (const p of this.particles) {
        const ll = this.map.unproject([p.x, p.y]);
        const uv = this.sample(ll.lat, ll.lng);
        if (!uv || p.age++ > this.maxAge) { Object.assign(p, this.newParticle(false)); continue; }
        const spd = Math.hypot(uv[0], uv[1]);
        const nx = p.x + uv[0] * k, ny = p.y - uv[1] * k;
        ctx.strokeStyle = `rgba(${this.ink},${Math.min(0.15 + spd / 22, 0.75)})`;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(nx, ny); ctx.stroke();
        p.x = nx; p.y = ny;
      }
    }
    requestAnimationFrame(() => this.frame());
  }
}
