// Where animals may walk and drink: one map over the 4 m zoning grid, rebuilt (never per frame) after zones, buildings,
// roads or terrain change. Pure logic without three.js, so test.mjs runs it in plain node.
const BUILDING_OR_ROAD = (o) => o === 1 || o === 2;    // core/World.js OCC
const GAP = 6;        // cells: a road or building footprint up to 24 m wide inside a habitat may be crossed
const WET_BAND = 3;   // cells of open water beside a habitat that hippos use
const NEAR = 14;      // metres of shore a herd spreads along
const TROUGH = { cx: 1.9, cz: 1.6, hx: 2.3, hz: 0.7 };  // the pump's trough in its own frame (buildings/builders.js)

export class Territory {
  constructor(world) {
    this.world = world;
    const n = world.grid.res * world.grid.res;
    this.terr = new Uint16Array(n);    // habitat whose animals may stand on this cell, 0 = none
    this.wet = new Uint16Array(n);     // open water that belongs to this habitat's hippos
    this.src = new Int32Array(n);      // nearest drinking place on foot (index into points), -1 = none reachable
    this.next = new Int32Array(n);     // the next cell on the way there
    this.dist = new Uint16Array(n);    // and how many cells it is
    this.points = [];                  // { x, z shore, nx, nz away from the water, hid, off least distance to stand, rx, rz where the herd waits, near }
    this.level = new Map();            // habitat id → how well watered it is, 0..1 (zoning's figure + pumps)
    this._queue = new Int32Array(n);
  }

  cell(x, z) {
    const g = this.world.grid, h = this.world.half;
    let ix = Math.floor((x + h) / g.cell), iz = Math.floor((z + h) / g.cell);
    ix = ix < 0 ? 0 : ix >= g.res ? g.res - 1 : ix; iz = iz < 0 ? 0 : iz >= g.res ? g.res - 1 : iz;
    return iz * g.res + ix;
  }

  /** May an animal of habitat `hid` stand here? */
  inside(x, z, hid, swims) {
    const c = this.cell(x, z);
    return this.terr[c] === hid || (swims && this.wet[c] === hid);
  }

  /** Is this a cell of the habitat itself, not a gap in it? Herds stay on those and only cross the gaps. */
  zoned(x, z, hid) { return this.world.grid.habitatId[this.cell(x, z)] === hid; }

  /** isWater(x, z) → boolean, waterOf(building) → how much of its habitat's need it covers (0 = not a water source). */
  rebuild(isWater, waterOf) {
    const w = this.world, g = w.grid, res = g.res, hid = g.habitatId, { terr, wet, points, level } = this;
    const water = (c) => { const ix = c % res; return isWater((ix + 0.5) * g.cell - w.half, ((c - ix) / res + 0.5) * g.cell - w.half); };
    terr.set(hid); wet.fill(0); points.length = 0; level.clear();
    for (const h of w.habitats.values()) level.set(h.id, h.water || 0);

    // gaps: a cell with the same habitat on both sides. A carved footprint needs one axis, bare ground both.
    const across = (c, step, before, after) => {
      let a = 0, b = 0, i = 1, k = 1;
      for (; i <= Math.min(GAP, before); i++) if (hid[c - i * step]) { a = hid[c - i * step]; break; }
      if (!a) return 0;
      for (; k <= Math.min(GAP, after); k++) if (hid[c + k * step]) { b = hid[c + k * step]; break; }
      return a === b && i + k <= GAP + 1 ? a : 0;
    };
    for (let c = 0; c < hid.length; c++) {
      const ix = c % res, iz = (c - ix) / res;
      if (hid[c]) {
        // two cells that touch only at a corner are one habitat to zoning: open the passage between them
        if (iz < res - 1) for (const s of [-1, 1]) {
          if ((s < 0 ? ix === 0 : ix === res - 1) || hid[c + res + s] !== hid[c] || hid[c + s] || hid[c + res]) continue;
          const via = water(c + s) ? c + res : c + s;
          if (!water(via)) terr[via] = hid[c];
        }
        continue;
      }
      if (terr[c]) continue;
      const x = across(c, 1, ix, res - 1 - ix), z = across(c, res, iz, res - 1 - iz);
      if (!x && !z) continue;
      const own = x && z ? (x === z ? x : 0) : BUILDING_OR_ROAD(g.occupancy[c]) ? x || z : 0;
      if (own && !water(c)) terr[c] = own;
    }

    this._shores(isWater, water);
    if (w.buildings) for (const b of w.buildings.values()) { const k = waterOf(b); if (k > 0) this._trough(b, k); }
    // where the rest of the herd waits: the first ground of the habitat proper behind the drinkers
    for (const p of points) {
      let d = p.off; while (d < 20 && !this.zoned(p.x + p.nx * d, p.z + p.nz * d, p.hid)) d += 2;
      if (d >= 20) d = p.off;
      p.rx = p.x + p.nx * d; p.rz = p.z + p.nz * d;
    }
    for (const p of points) { p.near = []; for (let i = 0; i < points.length; i++) { const q = points[i]; if (q.hid === p.hid && Math.hypot(q.x - p.x, q.z - p.z) < NEAR) p.near.push(i); } }
    this._paths();
  }

  /** A drinking place on every dry edge cell, where the ground meets the water; and the hippos' band of water. */
  _shores(isWater, water) {
    const w = this.world, g = w.grid, res = g.res, { terr, wet, points } = this, q = this._queue;
    const STEP = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let n = 0;
    for (let c = 0; c < terr.length; c++) {
      if (!terr[c]) continue;
      const ix = c % res, iz = (c - ix) / res, x = (ix + 0.5) * g.cell - w.half, z = (iz + 0.5) * g.cell - w.half;
      let found = false;
      for (const [dx, dz] of STEP) {
        const jx = ix + dx, jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= res || jz >= res) continue;
        const o = jz * res + jx;
        if (terr[o] || !water(o)) continue;
        if (!wet[o]) { wet[o] = terr[c]; q[n++] = o; }
        if (found) continue;
        found = true;
        let d = 0; while (d < g.cell && !isWater(x + dx * d, z + dz * d)) d += 0.25;
        points.push({ x: x + dx * d, z: z + dz * d, nx: -dx, nz: -dz, hid: terr[c], off: Math.max(0.5, d - g.cell * 0.5 + 0.1), near: null });
      }
    }
    for (let ring = 1, i = 0; ring < WET_BAND; ring++) for (const end = n; i < end; i++) {
      const c = q[i], ix = c % res, iz = (c - ix) / res;
      for (const [dx, dz] of STEP) {
        const jx = ix + dx, jz = iz + dz, o = jz * res + jx;
        if (jx < 0 || jz < 0 || jx >= res || jz >= res || terr[o] || wet[o] || !water(o)) continue;
        wet[o] = wet[c]; q[n++] = o;
      }
    }
  }

  /** Drinking places along the open side and both ends of a pump's trough (another water building: all round its middle). */
  _trough(b, amount) {
    const { points, terr, level } = this, t = b.type === 'pump' ? TROUGH : { cx: 0, cz: 0, hx: (b.w || 4) / 2, hz: (b.d || 4) / 2 };
    const cos = Math.cos(b.rot || 0), sin = Math.sin(b.rot || 0), served = new Set();
    const add = (lx, lz, nx, nz) => {
      const x = b.x + (t.cx + lx) * cos + (t.cz + lz) * sin, z = b.z - (t.cx + lx) * sin + (t.cz + lz) * cos;
      const wx = nx * cos + nz * sin, wz = nz * cos - nx * sin;
      for (let off = 0.8; off < 9; off += 0.5) {
        const hid = terr[this.cell(x + wx * off, z + wz * off)];
        if (!hid) continue;
        served.add(hid);
        if (off < 5) points.push({ x, z, nx: wx, nz: wz, hid, off, near: null });   // farther than that it cannot reach the trough
        break;
      }
    };
    const n = Math.max(2, Math.round(t.hx * 2 / 0.9));
    for (let i = 0; i <= n; i++) add(-t.hx + i * t.hx * 2 / n, t.hz, 0, 1);
    for (const e of [-1, 1]) for (const lz of [-0.4, 0.4]) add(e * t.hx, lz * t.hz, e, 0);
    if (b.type !== 'pump') for (let i = 0; i <= n; i++) add(-t.hx + i * t.hx * 2 / n, -t.hz, 0, -1);
    for (const hid of served) level.set(hid, Math.min(1, (level.get(hid) || 0) + amount));
  }

  /** From every drinking place outward over its own habitat: each cell learns the way to the nearest one. */
  _paths() {
    const res = this.world.grid.res, { terr, src, next, dist, points } = this, q = this._queue;
    src.fill(-1); next.fill(-1); dist.fill(0);
    let n = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], c = this.cell(p.x + p.nx * p.off, p.z + p.nz * p.off);
      if (terr[c] === p.hid && src[c] < 0) { src[c] = i; next[c] = c; q[n++] = c; }
    }
    for (let i = 0; i < n; i++) {
      const c = q[i], ix = c % res;
      for (let k = 0; k < 4; k++) {
        if ((k === 0 && ix === res - 1) || (k === 1 && ix === 0)) continue;
        const o = c + (k === 0 ? 1 : k === 1 ? -1 : k === 2 ? res : -res);
        if (o < 0 || o >= src.length || src[o] >= 0 || terr[o] !== terr[c]) continue;
        src[o] = src[c]; next[o] = c; dist[o] = dist[c] + 1; q[n++] = o;
      }
    }
  }

  /** Nearest cell of habitat `hid` to (x, z) → its centre in `out` { x, z }; false when the habitat is gone. */
  nearestCell(x, z, hid, out) {
    const w = this.world, g = w.grid, h = w.habitats.get(hid);
    if (!h || !h.cells.length) return false;
    let best = Infinity;
    for (let i = 0; i < h.cells.length; i++) {
      const c = h.cells[i], ix = c % g.res, cx = (ix + 0.5) * g.cell - w.half, cz = ((c - ix) / g.res + 0.5) * g.cell - w.half;
      const d = (cx - x) * (cx - x) + (cz - z) * (cz - z);
      if (d < best) { best = d; out.x = cx; out.z = cz; }
    }
    out.d = Math.sqrt(best);
    return true;
  }
}
