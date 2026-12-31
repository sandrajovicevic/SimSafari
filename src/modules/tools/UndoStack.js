// Bounded undo/redo stack. Every tool pushes an op = { label, undo(ctx), redo(ctx) } once an action
// completes (a stroke ends, a road is committed, a building is placed, ...). `undo`/`redo` on the op
// itself perform the inverse/forward mutation through the owning module's public API wherever
// possible; ops are free to mutate their own closure state (e.g. rewriting an id after a re-place)
// so repeated undo/redo cycles stay consistent. An op returns false when it found nothing to change and moved no money.
const CAP = 64; // spec asks for >= 50

/** The step found nothing to act on (the animal died, the road is gone): say so and forget the step. No money moved. */
function gone(ctx, what) {
  ctx.events.emit('ui:notify', { level: 'info', text: what === 'undo' ? 'Nothing left to undo there' : 'That cannot be done again' });
  return null;
}

export class UndoStack {
  constructor(cap = CAP) {
    this.cap = cap;
    this._undo = [];
    this._redo = [];
  }

  push(op) {
    this._undo.push(op);
    if (this._undo.length > this.cap) this._undo.shift();
    this._redo.length = 0;
  }

  canUndo() { return this._undo.length > 0; }
  canRedo() { return this._redo.length > 0; }
  sizes() { return { undo: this._undo.length, redo: this._redo.length }; }

  undo(ctx) {
    const op = this._undo.pop();
    if (!op) return null;
    try { if (op.undo(ctx) === false) return gone(ctx, 'undo'); } catch (err) { ctx.log.error(`[tools] undo "${op.label}" threw`, err); }
    this._redo.push(op);
    return op;
  }

  redo(ctx) {
    const op = this._redo.pop();
    if (!op) return null;
    try { if (op.redo(ctx) === false) return gone(ctx, 'redo'); } catch (err) { ctx.log.error(`[tools] redo "${op.label}" threw`, err); }
    this._undo.push(op);
    return op;
  }

  clear() { this._undo.length = 0; this._redo.length = 0; }
}
