// Authored vehicle models (public/assets/models/vinish-vehicles/, CC BY 4.0, tools/convert-vehicles.mjs).
// loadVehicleModels() turns them into the same model records build.js produces — geometry with material
// groups, wheel / lamp / seat mounts — so VehicleKit and vehicle.js treat both alike. Any missing file
// resolves to null and that kind keeps its procedural body.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const DIR = 'models/vinish-vehicles/';
export const MODEL_GROUPS = ['paint', 'trim', 'metal', 'glass'];

// Mounts in metres, body origin on the ground under the wheelbase centre, forward +Z. `half` = |x|.
const LAYOUT = {
  safari: { // open game viewer: driver, then rows of 3, 3 and 2 climbing to the back (ROWS in the converter)
    wheelR: 0.41, wheelW: 0.26, track: 0.79, zF: 1.44, zR: -2.16, spare: [0, 0.95, -3.24],
    head: [0.635, 0.885, 2.12], tail: [0.85, 1.00, -3.04], driver: [-0.42, 0.82, 0.08],
    seats: [[-0.52, 1.09, -0.98], [0.52, 1.09, -0.98], [-0.52, 1.29, -1.76], [0.52, 1.29, -1.76], [-0.31, 1.49, -2.54], [0.31, 1.49, -2.54], [0, 1.09, -0.98], [0, 1.29, -1.76]],
  },
  ranger: {
    wheelR: 0.44, wheelW: 0.30, track: 0.79, zF: 1.44, zR: -1.42, spare: [0.12, 1.13, -2.33],
    head: [0.635, 0.925, 2.12], tail: [0.85, 1.03, -2.12], driver: [-0.42, 0.80, -0.16], seats: [[0.42, 0.80, -0.16]],
  },
  minibus: {
    wheelR: 0.36, wheelW: 0.22, track: 0.85, zF: 2.40, zR: -1.70,
    head: [0.76, 0.93, 3.12], tail: [0.89, 1.02, -3.47], driver: [-0.45, 0.93, 1.18],
    seats: [[-0.70, 0.92, -0.56], [0.70, 0.92, -0.56], [-0.70, 0.92, -1.30], [0.70, 0.92, -1.30], [-0.70, 0.92, -2.08], [0.70, 0.92, -2.08], [-0.32, 0.92, -2.84], [0.32, 0.92, -2.84]],
  },
  service: {
    wheelR: 0.41, wheelW: 0.26, track: 0.79, zF: 1.44, zR: -2.16,
    head: [0.635, 0.885, 2.12], tail: [0.85, 1.00, -3.04], driver: [-0.42, 0.77, -0.16], seats: [[0.42, 0.77, -0.16]],
  },
};

const at = (p) => ({ x: p[0], y: p[1], z: p[2], yaw: 0 });
const pair = (p) => [{ x: -p[0], y: p[1], z: p[2] }, { x: p[0], y: p[1], z: p[2] }];

/** Merge the named nodes of a glTF into one geometry with a material group per name. */
function grouped(gltf, names) {
  const parts = names.map((n) => gltf.scene.getObjectByName(n)?.geometry);
  if (parts.some((g) => !g)) return null;
  const g = mergeGeometries(parts, true);
  g?.computeBoundingSphere();
  return g;
}

export async function loadVehicleModels(ctx, kindIds) {
  const files = await Promise.all([...kindIds, 'guest', 'wheel'].map((n) => ctx.assets.gltf(`${DIR}${n}.glb`)));
  const wheelFile = files.pop(), guestFile = files.pop();
  const wheel = wheelFile ? grouped(wheelFile, ['tyre', 'rim']) : null;
  if (!wheel) return null;                    // bodies are cut without wheels: all or nothing
  const kinds = {};
  kindIds.forEach((id, i) => {
    const L = LAYOUT[id], geometry = L && files[i] ? grouped(files[i], MODEL_GROUPS) : null;
    if (!geometry) return;
    // the wheel's dished face looks toward -x: the +x side turns it round (vehicle.js `flip`)
    const wheelMounts = [
      { x: -L.track, y: L.wheelR, z: L.zF }, { x: L.track, y: L.wheelR, z: L.zF, flip: true },
      { x: -L.track, y: L.wheelR, z: L.zR }, { x: L.track, y: L.wheelR, z: L.zR, flip: true },
    ];
    if (L.spare) wheelMounts.push({ ...at(L.spare), spare: true });
    const driverMount = at(L.driver), seatMounts = L.seats.map(at);
    kinds[id] = {
      authored: true, geometry, wheelR: L.wheelR, wheelW: L.wheelW, wheelMounts,
      headlightMounts: pair(L.head), taillightMounts: pair(L.tail),
      driverMount, seatMounts, allSeatMounts: [driverMount, ...seatMounts],
    };
  });
  const skin = guestFile?.scene.getObjectByName('skin')?.geometry, clothing = guestFile?.scene.getObjectByName('clothing')?.geometry;
  const guest = skin && clothing ? { skin, clothing } : null;   // null keeps build.js's simple passengers
  return Object.keys(kinds).length === kindIds.length ? { kinds, wheel, guest } : null;
}

/** Round headlamp lens (forward +Z) and upright tail lamp for the authored bodies. */
export function modelLampGeometry() {
  const head = new THREE.SphereGeometry(0.095, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  head.rotateX(Math.PI / 2); head.scale(1, 1, 0.3);
  const tail = new THREE.BoxGeometry(0.06, 0.18, 0.05);
  return { head, tail };
}
