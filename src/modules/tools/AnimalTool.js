// Animal tool: pick a species then click inside a habitat to release one (charged at the species price).
// With `move` set to an animal id (the Relocate button) the click moves that animal instead. With neither,
// clicking an animal inspects it (sets world.selection).
import { animalPrice, canAfford, pickEntity, spend } from './common.js';
import { ZONE } from '../../core/World.js';

function inHabitat(ctx, ground, text) {
  if (!ctx.modules.get('zoning')) return true;   // zoning absent: no habitat to check against
  const cell = ctx.world.cellAt(ground.x, ground.z);
  if (ctx.world.grid.zone[cell.index] === ZONE.HABITAT) return true;
  ctx.events.emit('ui:notify', { level: 'warn', text });
  return false;
}

function relocate(ctx, S, ground) {
  const animals = ctx.modules.get('animals'), id = S.options.move, a = animals.get?.(id);
  if (!a) { ctx.events.emit('ui:notify', { level: 'warn', text: 'That animal is no longer in the park' }); S.leave(); return; }
  if (!inHabitat(ctx, ground, 'Click inside a habitat to move the animal there')) return;
  const from = { x: a.x, z: a.z }, to = { x: ground.x, z: ground.z };
  if (!animals.relocate(id, to.x, to.z)) return;
  const go = (p) => (ctx2) => ctx2.modules.get('animals')?.relocate(id, p.x, p.z);
  S.undo.push({ label: 'animal:move', undo: go(from), redo: go(to) });
  ctx.events.emit('tool:applied', { tool: 'animal', detail: { moved: id, species: a.species } });
  S.leave();
  S.select('animal', id);
}

export const AnimalTool = {
  id: 'animal',
  needs: ['animals'],
  defaults: { species: null, move: null },

  activate(ctx, S) {},
  deactivate(ctx, S) {},

  pointerDown(ctx, S, e) {
    if (e.button !== 0 || !e.ground) return;
    const animals = ctx.modules.get('animals');
    if (!animals) return;
    if (S.options.move) { relocate(ctx, S, e.ground); return; }

    const species = S.options.species;
    if (!species) {
      const hit = pickEntity(ctx, e.ground.x, e.ground.z, { kinds: ['animal'] });
      S.select(hit ? hit.kind : null, hit ? hit.id : null);
      return;
    }
    if (!inHabitat(ctx, e.ground, 'Release animals inside a painted habitat')) return;
    const cost = animalPrice(ctx, species);
    if (!canAfford(ctx, cost, `a ${species}`)) return;
    const { x, z } = e.ground;
    const ids = animals.spawn(species, x, z, 1);
    if (!ids || !ids.length) return;
    spend(ctx, cost, 'animals');
    const state = { ids };
    S.undo.push({
      label: 'animal:release',
      undo(ctx) { const a = ctx.modules.get('animals'); if (a) for (const id of state.ids) a.remove(id); spend(ctx, -cost, 'animals'); },
      redo(ctx) { const a = ctx.modules.get('animals'); if (a) state.ids = a.spawn(species, x, z, 1) || []; spend(ctx, cost, 'animals'); },
    });
    ctx.events.emit('tool:applied', { tool: 'animal', detail: { species, id: ids[0], cost } });
  },

  update() {},
  key() {},
};
