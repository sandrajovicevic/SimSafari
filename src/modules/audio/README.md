# audio

Every sound in the game, fully synthesised with WebAudio — zero audio files. Day/night savannah
ambience (insects, frogs, birds, wind), spatialised animal calls, vehicle engines, thunder and UI
sounds, mixed through five buses. The AudioContext starts only after the browser grants a user
gesture (first pointerdown/keydown anywhere, or an explicit `start()`); before that the module is
loaded, subscribed and silent.

## How it works

* `buses.js` — master → `ambience | animals | vehicles | ui` routing + analysers (`getLevels`).
* `ambience.js` — layered synth beds (insect/frog/bird/wind) crossfaded continuously from
  `world.time` and `world.weather` (`setHint` lets other modules bias the mix near water/storms).
* `calls.js` / `dsp.js` — one-shot synthesis per species/UI sound (FM, noise bursts, formant-ish
  filters), scheduled through `spatial.js` PannerNodes from real world positions.
* `engine.js` — looping vehicle engines with rpm/load modulation (traffic drives these).
* `ui.js` — click/hover/confirm/error/chime/cash/place blips.
* `panel.js` — the in-page audio debug panel (buses, layers, levels).

## Public API — `ctx.modules.get('audio')`

```js
start() → Promise<boolean>             // resume/unlock the AudioContext (idempotent) → isRunning()
isRunning() → boolean
state() → string                       // 'idle' | 'suspended' | 'running' | 'closed' | 'unavailable'
play(sound, {x, z, y?, gain?, dist?}?) // one shot; omit position → at the camera target.
                                       // Also driven by the audio:play event. Keys in list().
list() → string[]                      // animals: lion elephant elephant_rumble zebra hyena
                                       //   wildebeest hippo ostrich
                                       // birds: dove tinkerbird warbler goaway hornbill nightjar
                                       // weather: thunder      ui: click hover confirm error chime cash place
setListener(pos, forward, up)          // camera pose (wired internally per frame)
setVolume(bus, v) / getVolume(bus)     // v 0..2, buses 'master'|'ambience'|'animals'|'vehicles'|'ui'
mute(on)
engine(id, {x, z, rpm, load?})         // start/update a looping vehicle engine
engineStop(id)
selfTest() → Promise<{sound: rmsDb}>   // renders every sound offline; works without a live context
lastSelfTest() → object | null         // details of that run (peak, zero-crossing estimate, seconds)
getLevels() → Float32Array             // rms dBFS per bus, in `buses` order (live, do not mutate)
getLayers() → Float32Array             // smoothed 0..1 level per ambience layer, in `layers` order
getLog() → entry[]                     // last 12 sounds, newest first: {sound, x, z, dist, t, bus}
setHint({water, storm, weather})       // override the ambience inputs (only the showcase does)
buses / layers                         // names: master ambience animals vehicles ui /
                                       //   wind grass birds insects frogs rain thunder fire
```

### Events

| event | direction | payload |
|---|---|---|
| `audio:play` | consumes | `{sound, x?, z?, gain?}` — the recommended way for other modules to trigger sounds |
| `ui:notify` | consumes | error blip for `error`, otherwise a chime (a low one for `warn`) |
| `economy:updated` | consumes | cash sound on positive income events |
| `time:set` | consumes | re-blends the ambience bed |
| `weather:changed` | consumes | rain/wind layer + thunder scheduling |
| `tool:selected` | consumes | click |
| `building:placed` | consumes | place sound |
| `animal:state` | consumes | plays the species call when the state matches call/roar/trumpet/etc. (no state `animals` emits today does; calls in the game come from this module's own random scheduler, `engine.js _wild`) |
| `vehicle:despawned` | consumes | stops that vehicle's engine loop |

## Modules consumed (all optional)

`animals` (positions for spatialised calls), `environment` (weather hints). Both null-checked; the
module is fully functional without them.

## Presets

| preset | tod | what it shows |
|---|---|---|
| `overview` | 15 | afternoon mix: gusting wind, grass rustle, birds, spontaneous calls |
| `close` | 16.5 | animal-call burst: every species cycling at 15–40 m around the camera target |
| `night` | 22 | night mix: insects/frogs dominant, birds ~0, wind low |
| `storm` | 17 | storm bed: rain noise, wind up, thunder |

Judged from the JSON (`getLevels`/`getLayers`/`getLog` via `--eval`), not the pixels: `tools/screenshot.mjs` launches with
the autoplay policy off, so the AudioContext starts by itself. `node src/modules/audio/shot.mjs` captures the page with the
panel and writes the `selfTest()` table.

## Measured

(from the wave-1 integration review, JSON captured via `--gesture --eval`): master −20.2 dBFS with a
populated 40 Hz–16 kHz spectrum; night layer mix insects 1.00, frogs 1.00, birds 0.15, wind 0.41;
spatialised lion/hyena/nightjar/elephant-rumble scheduled at real distances 35–265 m. Draw calls: 0
(no WebGL work). Console errors: 0.

## Fire crackle layer (Wave P2, 2026-09-26)

New ambience layer `fire` (LAYER_NAMES order: ..., thunder, fire): a low roar (brown noise,
lowpassed 140 Hz) plus a crackle band (white noise, highpass 2.4 kHz + bandpass 3.4 kHz,
amplitude-jittered by two incommensurate square LFOs). The engine samples the simulation's burn
grid every 0.5 s: level = 1 at the front, fading to 0 at ~250 m, floored at 0.18 while any cell
burns; rain douses the layer. Meters extend automatically (panel reads LAYER_NAMES).

## Known gaps (honest)

* `vehicles` and part of the `animals` bus read −inf dB in still captures because their sounds are
  scheduled on sim events that had not fired at capture time; a capture timed to a triggered call
  proves the spatial chain end to end (done once in wave 1, not automated).
* Synth calls are impressionistic, not species-accurate transcriptions — a hyena is "readably hyena",
  not a recording. No audio recording exists anywhere in the project to compare against.
* Engines are one generic diesel loop modulated per vehicle kind; no idle-vs-move transmission
  whine, no horn.
* No music. SimSafari's menu theme is out of scope (and would need a composition, not a synth bed).
* iOS Safari requires the unlock gesture inside a touchend — the pointerdown path here covers
  desktop and Android but is untested on iOS.
