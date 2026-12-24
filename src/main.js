import { App } from './core/App.js';
import { parseParams } from './core/Showcase.js';
import { chooseStart } from './core/Saves.js';
import { askStart } from './core/StartScreen.js';

let start = null;
try { start = await chooseStart(parseParams(), askStart); } catch (e) { console.error('[core] saved games unavailable', e); }

const app = new App(document.getElementById('app'), start);
app.start().catch((e) => {
  // The loop is already running; this only means module setup failed at the top level.
  console.error('[core] start failed', e);
});
