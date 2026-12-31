// Building tool: ghost preview from buildings.preview(), validity colouring from canPlace(),
// rotation (R / shift+R), place on click, bulldoze mode.
import { pickEntity, spend, canAfford, healZones, keepZones } from './common.js';

export const BuildingTool = {
  id: 'building',
  needs: ['buildings'],
  defaults: { type: null, rot: 0, bulldoze: false },

  activate(ctx, S) {},

  deactivate(ctx, S) {
    ctx.modules.get('buildings')?.preview?.(null);
  },

  pointerDown(ctx, S, e) {
    if (e.button !== 0 || !e.ground) return;
    const buildings = ctx.modules.get('buildings');
    if (!buildings) return;

    if (S.options.bulldoze) {
      const hit = pickEntity(ctx, e.ground.x, e.ground.z, { kinds: ['building'] });
      if (hit) S.remove('building', hit.id);
      return;
    }
    const type = S.options.type;
    if (!type) return;
    const chk = buildings.canPlace(type, e.ground.x, e.ground.z, S.options.rot);
    if (!chk.ok) { ctx.events.emit('ui:notify', { level: 'warn', text: `cannot place ${type}: ${chk.reasons.join(', ')}` }); return; }
    const cost = buildings.getType(type)?.cost || 0;
    if (!canAfford(ctx, cost, buildings.getType(type)?.name || type)) return;
    const zones = keepZones(ctx);
    const id = buildings.place(type, e.ground.x, e.ground.z, S.options.rot);
    if (!id) return;
    spend(ctx, cost, 'buildings');
    const rec = buildings.get(id);
    const state = { burnt: false };
    S.undo.push({
      label: 'building:place',
      undo(ctx) {
        const b = ctx.modules.get('buildings');
        state.burnt = isRuin(b?.get(id));                      // a ruin is worth nothing, also through undo
        if (!b?.remove(id)) return false;
        healZones(ctx, zones);
        if (!state.burnt) spend(ctx, -cost, 'buildings');
      },
      redo(ctx) {
        if (!putBack(ctx, rec, state.burnt)) return false;
        if (!state.burnt) spend(ctx, cost, 'buildings');
      },
    });
    ctx.events.emit('tool:applied', { tool: 'building', detail: { type, id, cost } });
  },

  update(ctx, S) {
    const buildings = ctx.modules.get('buildings');
    if (!buildings) return;
    if (S.options.bulldoze || !S.options.type) { buildings.preview(null); return; }
    const input = ctx.app.input;
    if (!input.groundValid) { buildings.preview(null); return; }
    const chk = buildings.canPlace(S.options.type, input.ground.x, input.ground.z, S.options.rot);
    buildings.preview(S.options.type, input.ground.x, input.ground.z, S.options.rot, chk.ok);
  },

  key(ctx, S, e) {
    if (e.code === 'KeyR') S.options.rot = (S.options.rot + (e.shift ? Math.PI / 2 : Math.PI / 12)) % (Math.PI * 2);
  },
};

/** Burned down: nothing left to sell. */
export function isRuin(rec) { return rec?.state === 'burnt'; }

/** Put a removed building back under its old id, so older undo steps still find it. */
export function putBack(ctx, rec, ruin) {
  const b = ctx.modules.get('buildings');
  if (!b?.place(rec.type, rec.x, rec.z, rec.rot, { force: true, id: rec.id })) return false;
  if (ruin) b.setState(rec.id, { state: 'burnt', staff: 0, visitors: 0 });
  return true;
}
