// Road edits that survive a changed graph. An edge id lives only until the next junction: drawing a branch splits the
// road it starts from into two new edges, and adding a road back never returns its old id. So an undo step remembers
// where a road ran (its pieces) and looks for whatever runs there now.
import { distToPolyline } from './common.js';

const ON_PATH = 1.5;     // m: splitting and re-sampling moves a road by centimetres
const SNAP = 6.5;        // m: roads.addRoad pulls a control point closer than 6 m onto another road
const CTRL_STEP = 4;     // m between the control points a road is laid again through

export const NEXT_KIND = { dirt: 'gravel', gravel: 'paved' };

/** What an undo step keeps of one edge. */
export function pieceOf(edge) { return { points: Array.from(edge.points), kind: edge.kind, width: edge.width, length: edge.length }; }

export function piecesOf(roads, ids) {
  const out = [];
  for (const id of ids) { const e = roads.getEdge(id); if (e) out.push(pieceOf(e)); }
  return out;
}

/** Edges that now lie where `piece` ran, newest first, no more metres of them than it had. */
export function edgesOn(roads, piece) {
  const hits = [];
  for (const e of roads.edges().values()) {
    if (e.kind !== piece.kind || e.length > piece.length + ON_PATH * 2) continue;
    let on = true;
    for (let i = 0; i < e.points.length && on; i += 2) on = distToPolyline(piece.points, e.points[i], e.points[i + 1]) <= ON_PATH;
    if (on) hits.push(e);
  }
  hits.reverse();   // the same track laid twice: undo takes the later one
  const out = [];
  let left = piece.length + ON_PATH * 2;
  for (const e of hits) if (e.length <= left) { out.push(e); left -= e.length; }
  return out;
}

/** Remove whatever is left of these pieces. Returns the share of their length that really went (0..1). */
export function takeAway(roads, pieces) {
  let total = 0, gone = 0;
  for (const p of pieces) {
    total += p.length;
    for (const e of edgesOn(roads, p)) if (roads.removeRoad(e.id)) gone += e.length;
  }
  const share = total > 0 ? gone / total : 0;
  return share > 0.98 ? 1 : share;   // re-sampling after a split shortens a curve a little
}

/** Lay a removed road again where it ran. Returns the new edge ids ([] when roads refuses: a stub under 6 m). */
export function layAgain(roads, piece) {
  const p = piece.points, n = p.length >> 1, pts = [[p[0], p[1]]];
  const every = Math.max(1, Math.round(CTRL_STEP / Math.max(0.5, piece.length / Math.max(1, n - 1))));
  for (let i = every; i < n - 1; i += every) {
    const x = p[i * 2], z = p[i * 2 + 1];
    // a point beside a junction would be pulled onto the other road and cut it
    if (roads.nearestNode(x, z, SNAP) || roads.nearestEdge(x, z, SNAP)) continue;
    if (Math.hypot(x - p[0], z - p[1]) < SNAP || Math.hypot(x - p[n * 2 - 2], z - p[n * 2 - 1]) < 1) continue;
    pts.push([x, z]);
  }
  pts.push([p[n * 2 - 2], p[n * 2 - 1]]);
  return roads.addRoad(pts, piece.kind, piece.width) || [];
}

/** Change the surface of a standing road. roads has no call for this. Removing the edge and adding it again would strand
 *  every truck on it (traffic keeps the edge id), so the live record roads hands out is changed and roads told to redraw.
 *  Requested: roads.setKind(id, kind). It is used as soon as it exists. */
export function setKind(ctx, roads, edge, kind, width = roads.KINDS?.[kind]?.width ?? edge.width) {
  if (roads.setKind) return roads.setKind(edge.id, kind, width) !== false;
  edge.kind = kind; edge.width = width;
  ctx.world.roads.version++;
  roads.rebuild?.();
  return true;
}
