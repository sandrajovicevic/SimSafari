<div align="center">

# SimSafari

**Build and run an African safari park in your browser.**
Shape the land, plant the food, release the herds, bring in the visitors, and keep it all alive and solvent.

[![CI](https://github.com/sandrajovicevic/SimSafari/actions/workflows/ci.yml/badge.svg)](https://github.com/sandrajovicevic/SimSafari/actions/workflows/ci.yml)
![Three.js r185](https://img.shields.io/badge/Three.js-r185-black?logo=threedotjs)
![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES%20modules-F7DF1E?logo=javascript&logoColor=black)
![Platform](https://img.shields.io/badge/platform-desktop%20browser-3c7a5a)

[Quick start](#quick-start) · [How to play](#how-to-play) · [Controls](#controls) · [How it was built](#how-it-was-built) · [Known limitations](#known-limitations)

![A zebra herd grazing below the escarpment](docs/images/hero.jpg)

</div>

SimSafari is a modern 3D park-management game inspired by the 1998 classic of the same name. You start with a small
working park and decide what it becomes. Underneath the scenery is a real food web: plants feed grazers, grazers feed
lions, and every herd is limited by the land you give it.

> [!NOTE]
> This is an unofficial fan project. It is not affiliated with or endorsed by Electronic Arts or Maxis, and it
> contains no code, art, sound or text from the original game.

> [!TIP]
> **Your park saves itself** at the end of each game day and when you leave the tab. Press <kbd>L</kbd> for named saves.

## Contents

- [My role and the agents' role](#my-role-and-the-agents-role)
- [Features](#features)
- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [How to play](#how-to-play)
- [Controls](#controls)
- [Game options](#game-options)
- [Troubleshooting](#troubleshooting)
- [How it was built](#how-it-was-built)
- [Project structure](#project-structure)
- [Development](#development)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [Credits](#credits)
- [Licence](#licence)

## My role and the agents' role

**The idea and the brief are mine.** I wanted a modern management game in the spirit of the 1998 original. I started from a
written brief: one folder per module, builder agents, a separate critic agent that writes no code, screenshots instead of
claims, and scores that are never inflated. Claude checked the brief before any work began and found that it compared the
game with itself. I had it changed so that the 1998 game sets the scope of the gameplay.

**Decisions I made along the way**

- **Salt licks don't promise more sightings.** I first asked for the effect to be made real. When measurements showed it
  could just as easily lower sightings, I dropped the claim ([the record](docs/requests/p5.md)).
- **Lions are not released in pairs on small maps.** The pair died out in all three tests, so I rejected the idea
  ([#36](https://github.com/sandrajovicevic/SimSafari/pull/36)).
- **No agent pushes straight to `main`.** I had set up a daily agent that worked by itself. I paused it so that changes
  go through reviewed pull requests ([the workflow](.github/workflows/dev-agent.yml)).

**What the agents did.** They wrote the code, tests and documentation, took the screenshots, and reviewed each other's
work. Most of it was done with Claude Code, and some with Z Code.

## Features

- **A living food web.** 12 animal species and 10 plants. Overgraze a habitat and its food runs out; remove the prey
  and the lions starve a few weeks later.
- **Hands-on park building.** Sculpt terrain, lay dirt, gravel and paved roads, paint fenced habitats, and place 16
  kinds of buildings, with 64 steps of undo.
- **A business to run.** Set ticket and room prices, hire and pay staff, and borrow from the bank when you must.
- **Safari tours.** Open trucks carry guests around the park and stop when they spot animals. Good sightings raise
  satisfaction, which builds your reputation, which brings more visitors.
- **Things go wrong.** Droughts, wildfires, disease, locusts, poachers and bad press, with tools to fight back.
- **Four missions** with one to three stars, or open-ended free play.
- **Three advisors.** An ecologist, a treasurer and a village liaison tell you what they see in your park.
- **Your park saves itself.** Keep as many named saves as you like, and take a park to another computer
  as a file.
- **Field guide and quiz** covering every animal and plant in the game.
- **Day and night**, weather, wet and dry seasons, and sound generated entirely in code.

## Screenshots

| | |
|---|---|
| ![Safari truck with guests](docs/images/truck.jpg)<br>*Guests on tour in an open safari truck* | ![Thatched lodge buildings beside the park road](docs/images/lodge.jpg)<br>*The lodge area in late afternoon* |
| ![Elephants among acacias](docs/images/woodland.jpg)<br>*Elephants in the acacia woodland* | ![Fever trees along the river](docs/images/river.jpg)<br>*Fever trees along the river* |
| ![Daily report](docs/images/ui-report.jpg)<br>*The daily report: money, visitors, animals* | ![Objectives](docs/images/ui-objectives.jpg)<br>*Tracking a mission* |

## Quick start

There is no hosted version yet, so you run the game on your own computer. It takes a few minutes.

**You need**

- [Node.js](https://nodejs.org/) 20.19 or later in the 20.x line, or 22.12 or later
- [Git](https://git-scm.com/) with [Git LFS](https://git-lfs.com/) (used for some ground textures)
- A current desktop browser with WebGL 2 and a graphics card. A screen at least
  1280 pixels wide.

**Install and run**

```bash
git lfs install
git clone https://github.com/sandrajovicevic/SimSafari.git
cd SimSafari
npm install
npm run dev
```

Then open **<http://127.0.0.1:5173>**. The first load builds the whole world, so give it a moment.

<details>
<summary><b>Run an optimised build instead</b></summary>

```bash
npm run build
npm run preview
```

This serves the finished build on the same address. Stop `npm run dev` first, because both use port 5173.

</details>

## How to play

### The goal

Keep animals healthy and visitors happy while staying in the black. Play freely for as long as you like, or press
<kbd>G</kbd> and take on a mission.

### What you start with

The game opens at noon on day 1 with a running park: an entrance gate, a lodge area, a road loop, four fenced habitats
with 80 animals, staff, tour trucks and about $245,000.

| Habitat | Who lives there |
|---|---|
| Plains | Zebra, wildebeest, impala, ostrich, rhino |
| Acacia Woodland | Giraffe, elephant, warthog |
| Pride Kopje | Lions, with impala as prey |
| River Wetland | Hippo, buffalo |

![The main screen](docs/images/ui-hud.jpg)

The **top bar** shows money, visitors, date and weather, and holds the speed controls. The **toolbar** along the bottom
holds everything you can build. The **minimap** sits in the corner. Click any animal, building, road or habitat to
inspect it.

### Your first ten minutes

1. **Look around.** Pan with <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd>, turn with the right mouse button, zoom
   with the wheel. Trucks leave the gate from 7:00 to 16:00 while visitors are in the park.
2. **Check your animals.** Click one to see how happy it is and what it needs, then click the ground inside a habitat to
   see that habitat's quality. The lowest score is where to start.

   ![An elephant's wellbeing, needs and facts](docs/images/ui-elephant.jpg)

3. **Feed them.** Press <kbd>6</kbd> and plant something the residents eat. Each plant card lists who it feeds, and a
   habitat's *Food* section shows who is short.
4. **Add water.** Press <kbd>4</kbd> and place a *Water Pump & Trough* in any dry habitat. Lack of water is the usual
   reason a habitat scores badly.

   ![Zebras drinking at a water pump](docs/images/pump.jpg)

5. **Check your team.** Press <kbd>P</kbd>. If a job is short-handed, hire someone. Set your ticket price here too.
6. **Grow the park.** Press <kbd>3</kbd> and paint a new habitat, which fences itself. Connect it with a road
   (<kbd>2</kbd>), then release animals inside it (<kbd>5</kbd>, one per click).
7. **Let a day pass.** Press <kbd>.</kbd> to speed up. The daily report opens at the start of each day and shows where
   the money went.

A game day lasts 8 minutes at normal speed, about 2 min 40 s at 3× and 48 seconds at 10×.

### How the park works

```mermaid
flowchart TB
  Rain([Rain]) --> Plants
  You([You plant, build and add water]) --> Plants
  You --> Quality
  Plants -->|food| Herbivores -->|prey| Predators
  Plants --> Quality[Habitat quality]
  Quality --> Happy[Happy animals] --> Births
  Herbivores --> Sightings
  Predators --> Sightings
  Sightings --> Satisfaction[Visitor satisfaction] --> Reputation --> Money[More visitors, more money]
```

- **Habitat quality** depends on grass, trees, water, space, cover and how close the predators are. Each species wants a
  different mix.
- **Animals live in their habitat.** They stay inside its fence and walk to the river or a pump to drink. A habitat with
  neither leaves them thirsty and unhappy.
- **Happy animals breed.** Unhappy ones stop breeding, and after three bad days in a row they start to leave.
- **Space and food set the limit.** A habitat supports only as many animals as its land and plants can feed.
- **Predators need prey in the same habitat.** Lions eat zebra, wildebeest, buffalo, impala and warthog. Cheetahs eat
  impala, warthog and ostrich.
- **Visitors pay** for tickets, rooms and shops. Variety and close sightings keep them satisfied.
- **Seasons turn every 90 days**, starting dry. The dry season brings visitors, droughts and lightning fires. The wet
  season brings rain and fresh growth, but fewer visitors, so save for it. Locusts may follow the first rains.
- **Staff keep it running.** Too few keepers and animals suffer; too few rangers and poachers move in. Letting people go
  damages the village's trust for weeks.
- **Bankruptcy** closes the gate if your balance stays below −$50,000 for five days in a row. Borrow or sell animals to
  get back above zero and visitors return.

### Missions

Press <kbd>G</kbd> to pick one. Each has a deadline and awards up to three stars.

| Mission | Win by | Deadline | Hint |
|---|---|---|---|
| **The Pride Grows** | Keeping 6 or more lions for 60 days running | 180 days | Buying lions isn't enough. Add zebra and impala so the pride can eat. |
| **A Balanced Range** | Holding the biodiversity index at 92 or higher for 60 days | 240 days | Keep many species in even numbers rather than one huge herd. |
| **In the Black** | Reaching $900,000, net of loans | 365 days | Raise room rates in the camp panel until rooms stop filling. |
| **Fire Season** | Surviving three wildfires, losing at most 1 building and 20 hectares | 90 days | Drop water around a fire early, before it reaches the lodge. |

### When things go wrong

| Event | What happens | What you can do |
|---|---|---|
| Drought | Water shrinks and thirsty species suffer first | Add water pumps; plant drought-hardy species |
| Wildfire | Burns plants and buildings in the dry season. A burnt building is rebuilt for 40% of its price when you can afford it | <kbd>8</kbd>: cut a firebreak or drop water |
| Locusts | Eat grass and shrubs after a drought breaks | <kbd>9</kbd>: spray the swarm |
| Disease | One species falls ill and vet costs rise | Build a veterinary clinic and avoid overcrowding |
| Poachers | Kill valuable animals | Hire rangers and build a ranger station. The liaison warns you when the risk rises |

<details>
<summary><b>Animals: what they need</b></summary>

| Animal | Price | Diet | Prefers | Space each |
|---|---:|---|---|---|
| Elephant | $12,000 | Mixed | Trees and water | 5,000 m² |
| Giraffe | $6,000 | Browser | Plenty of trees | 3,500 m² |
| Zebra | $1,500 | Grazer | Open grass, some water | 1,200 m² |
| Wildebeest | $1,000 | Grazer | Open grass, some water | 900 m² |
| Buffalo | $2,500 | Grazer | Grass close to water | 1,500 m² |
| Rhino | $15,000 | Grazer | Grass, some water and cover | 5,000 m² |
| Hippo | $7,000 | Grazer | Water above all | 1,000 m² |
| Impala | $500 | Browser | Grass and trees mixed | 500 m² |
| Warthog | $400 | Mixed | Grass with some cover | 600 m² |
| Ostrich | $900 | Mixed | Open, dry grassland | 1,200 m² |
| Lion | $9,000 | Predator | Prey, space and cover | 9,000 m² |
| Cheetah | $8,000 | Predator | Prey and wide open grass | 12,000 m² |

Selling an animal pays 60% of its price.

</details>

<details>
<summary><b>Plants: who they feed</b></summary>

| Plant | Type | Likes | Feeds |
|---|---|---|---|
| Red-oat grass | Grass | Moderate rain | Zebra, wildebeest, buffalo, hippo |
| Couch grass | Grass | Dry ground | Impala, warthog, zebra, rhino |
| Weeping lovegrass | Grass | Drought | Wildebeest, rhino, ostrich |
| River sedge | Grass | Wet ground | Hippo, buffalo |
| Aloe | Shrub | Drought | Elephant, warthog, ostrich |
| Sour plum | Shrub | Moderate rain | Impala, elephant, giraffe |
| Umbrella thorn | Tree | Dry ground | Giraffe, elephant, impala |
| Knobthorn | Tree | Moderate rain | Giraffe, elephant |
| Marula | Tree | Moderate rain | Elephant, warthog, impala, giraffe |
| Baobab | Tree | Drought | Elephant |

Grass spreads quickly, shrubs slowly and trees very slowly.

</details>

<details>
<summary><b>Buildings: cost and running cost</b></summary>

| Building | Cost | Upkeep per day | Purpose |
|---|---:|---:|---|
| Entrance Gate & Ticket Office | $48,000 | $240 | Where visitors arrive |
| Safari Lodge | $320,000 | $1,850 | 24 beds, top-rate rooms |
| Guest Cottage | $88,000 | $520 | 6 beds, mid-rate |
| Tented Camp Unit | $13,000 | $95 | 2 beds, budget |
| Restaurant & Bar | $125,000 | $720 | Better stays, extra income |
| Gift Shop | $56,000 | $270 | Extra income per visitor |
| Ranger Station | $72,000 | $430 | Lowers the poaching risk |
| Veterinary Clinic | $98,000 | $580 | Fewer outbreaks, fewer deaths |
| Workshop & Garage | $66,000 | $310 | Cheaper upkeep and better roads. Two count |
| Hide | $27,000 | $150 | Closer sightings, happier visitors |
| Viewing Tower | $44,000 | $210 | Closer sightings, happier visitors |
| Water Pump & Trough | $19,000 | $130 | Waters the whole habitat it stands in |
| Feeding Station | $9,500 | $85 | Extra food for every plant-eater in its habitat |
| Staff House | $23,000 | $115 | Better staff morale. Four count |
| Toilets | $21,000 | $140 | Happier visitors. Two count |
| Car Park | $42,000 | $160 | Less crowding on busy days |

Select a building and press *Demolish* to get half its price back. A burnt ruin pays nothing.

Select a dirt or gravel road to upgrade it where it lies; the button shows the price.

</details>

![Camp and advisors](docs/images/ui-camp.jpg)
*Press <kbd>C</kbd> to set room rates and hear from your advisors.*

![Park management](docs/images/ui-manage.jpg)
*Press <kbd>P</kbd> to set ticket prices, staff and wages, or to borrow money.*

## Controls

### Camera

| Action | Input |
|---|---|
| Move | <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd>, arrow keys, or drag with the middle mouse button |
| Rotate and tilt | Drag with the right mouse button |
| Rotate | <kbd>Q</kbd> / <kbd>E</kbd> |
| Tilt | <kbd>R</kbd> / <kbd>F</kbd> |
| Zoom | Mouse wheel, or <kbd>+</kbd> / <kbd>−</kbd> |

### Game

| Action | Key | Action | Key |
|---|---|---|---|
| Pause or resume | <kbd>Space</kbd> | Settings | <kbd>O</kbd> |
| Slower / faster | <kbd>,</kbd> / <kbd>.</kbd> | Objectives | <kbd>G</kbd> |
| Daily report | <kbd>J</kbd> | Camp and advisors | <kbd>C</kbd> |
| Field guide | <kbd>B</kbd> | Show or hide minimap | <kbd>M</kbd> |
| Park management | <kbd>P</kbd> | Hide the interface | <kbd>H</kbd> |
| Save and load | <kbd>L</kbd> | Close or cancel | <kbd>Esc</kbd> |

### Saving

When a saved park exists, the game opens with a start screen: continue, pick another save, or start a new park. The
game keeps one autosave for this park and one for the park you played before it. Named saves (<kbd>L</kbd>) stay until
you delete them.

Saves live in your browser, on this computer and at this address, and clearing the browser's site data deletes them. To
keep a copy or play on another computer, press <kbd>L</kbd> and choose **Export** next to a save. You get a file of about
2 MB, such as `Serengeti-Ridge-day-13.safari`. On the other computer, choose **Import from file** in the same panel, then
load the park. An import is always added as a new save and never replaces one.

| | |
|---|---|
| ![The save and load panel](docs/images/ui-saves.jpg)<br>*Press <kbd>L</kbd> to save, load, replace or delete* | ![The start screen](docs/images/ui-start.jpg)<br>*The start screen when a saved park exists* |

### Building

| Key | Toolbar | How to use it |
|---|---|---|
| <kbd>1</kbd> | Terrain | Hold and drag to raise, lower, flatten, smooth or paint |
| <kbd>2</kbd> | Roads | Click to add points. **Double-click or press <kbd>Enter</kbd> to finish.** <kbd>Backspace</kbd> removes the last point. *Bulldoze* removes roads and buildings |
| <kbd>3</kbd> | Zones | Hold and drag to paint, for $94 a hectare. Habitats fence themselves |
| <kbd>4</kbd> | Buildings | Click to place, <kbd>R</kbd> to rotate |
| <kbd>5</kbd> | Animals | Click inside a habitat to release one animal |
| <kbd>6</kbd> | Plants | Click to plant a patch |
| <kbd>7</kbd> | View | Map overlays: habitat quality, animal happiness, vegetation and road use |
| <kbd>8</kbd> | Fire | Drag a firebreak, or click to drop water |
| <kbd>9</kbd> | Wildlife | Place a salt lick, or spray locusts |

<kbd>[</kbd> and <kbd>]</kbd> change the brush size. <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes, and
<kbd>Ctrl</kbd>+<kbd>Y</kbd> or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> redoes. With something selected, press
<kbd>Delete</kbd> twice within three seconds to remove it.

## Game options

Add these to the address, for example `http://127.0.0.1:5173/?seed=7&quality=medium`.

| Option | Values | What it does |
|---|---|---|
| `quality` | `low`, `medium`, `high` (default) | Graphics quality. Also in Settings (<kbd>O</kbd>) |
| `seed` | Any number (default `1`) | A different landscape. The same seed always gives the same park |
| `mission` | `pride`, `balanced-range`, `in-the-black`, `fire-season` | Starts straight into a mission |
| `tod` | `0` to `24` | Starting hour of the day |

The game is balanced and tested on seed 1. Other seeds work but may be harder or easier.

## Troubleshooting

| Problem | Try this |
|---|---|
| It stutters | Set quality to *Medium* or *Low*. In Settings, turn on *Show frame rate* to see the effect |
| Still slow | Check that your browser uses your graphics card: turn on hardware acceleration and update the driver |
| `Port 5173 is already in use` | Another copy is running. Close it first; the port is fixed |
| The ground looks blurry or plain | The Git LFS files are missing. Run `git lfs install`, then `git lfs pull` |
| Cloning warns about "files that should have been pointers" | Harmless. Those files are stored directly in the repository |
| No sound | Click once in the game. Browsers block sound until you do |

## How it was built

### Technology

| Part | Choice |
|---|---|
| Rendering | [Three.js](https://threejs.org/) r185 on WebGL 2, with custom GLSL shaders |
| Language | Plain JavaScript modules, about 38,000 lines. No framework and no TypeScript |
| Build tool | [Vite](https://vite.dev/) 8 |
| Interface | HTML and CSS drawn over the 3D view |
| Sound | Synthesised live with the Web Audio API. There are no audio files |
| Testing | Node test scripts, plus [Playwright](https://playwright.dev/) driving the real game |

Three.js is the only thing the game itself depends on, and it makes no outside network requests while running.

### Architecture

The game is a small core and 15 independent modules. A module never imports another. They talk through published
functions and an event bus, so one can fail or be replaced without taking down the rest.

```mermaid
flowchart TB
  subgraph Core
    direction LR
    App --- World[Shared world data] --- Bus[Event bus] --- Rng[Seeded random numbers]
  end
  Core --> Nature[terrain · environment · props · animals]
  Core --> Built[roads · zoning · buildings · traffic]
  Core --> Play[simulation · tools · ui · audio]
  Core --> Look[effects]
  Core --> Scenes[park · savannah]
```

[ARCHITECTURE.md](ARCHITECTURE.md) is the full contract, and every module folder has its own README, including an
honest list of known gaps.

### The simulation

It runs separately from the graphics and can play a whole park with no screen, which is how it is tested. All chance
comes from one seed, so the same seed and the same choices always give the same result. The balance was tuned by running
the park for weeks or months of game time and measuring what happened.

### The graphics

- **Terrain:** a generated landscape blended from photographed ground textures. Cliffs mix shifted copies of the rock
  photo so no pattern repeats.
- **Plants:** grass, leaves and shrubs are cards baked from scanned plants. Distant trees become flat images lit to
  match the sun.
- **Light:** a calculated sky, sun, moon and stars, soft shadows in three distance bands, and film-style colour.
- **Speed:** everything repeated is drawn in batches. The full daytime view takes about 356 draw calls and 3.6 million
  triangles.

If a model or texture is missing, the game falls back to a version generated in code.

### The process

I built SimSafari by directing AI coding agents, mainly [Claude Code](https://claude.com/claude-code).
[My role](#my-role-and-the-agents-role) is described above. The work ran in rounds:

1. A written spec for each part, in [`docs/specs`](docs/specs).
2. A *builder* agent that could change only its own module.
3. A separate *critic* agent that took its own screenshots and scored the result against real photographs and
   commercial games. Its reports, including the failures, are in [`docs/critic`](docs/critic).
4. Automated scenarios that play the real game and check that the rules still hold.

## Project structure

```text
SimSafari/
├── index.html            Page the game runs in
├── src/
│   ├── core/             Renderer, world data, camera, events, random numbers
│   └── modules/          One folder per module, each with its own README
├── public/assets/        Models and textures
├── docs/
│   ├── ASSETS.md         Source, author and licence of every asset
│   ├── specs/            Design specs
│   └── critic/           Review reports
├── tools/                Tests, screenshots and asset conversion
├── ARCHITECTURE.md       Technical contract between modules
└── CLAUDE.md             Working rules for AI agents
```

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Development server with live reload |
| `npm run build` | Production build in `dist/` |
| `npm run lint` | Project rules, such as no unseeded randomness and no cross-module imports |
| `node src/modules/simulation/test.mjs` | Simulation tests (314) |
| `node src/modules/animals/test.mjs` | Animal behaviour tests: water, fences, herds |
| `node tools/guide-animals.test.mjs` | Field guide animal tests (124) |
| `node tools/guide-ui.test.mjs` | Field guide and quiz tests (61) |
| `node tools/fidelity.mjs --scenarios baseline` | Plays the real game and checks the outcome. 25 scenarios are available. Needs the dev server running |
| `node tools/save-file.test.mjs` | Park file tests (20) |
| `node tools/export-path.mjs` | Exports a park and imports it in a fresh browser. Needs the dev server running |
| `node tools/save-path.mjs` | Saves, loads and continues the real game, and checks that nothing is lost. Needs the dev server running |
| `node tools/player-path.mjs` | Plays the real game with mouse and keyboard and checks the results. Needs the dev server running |
| `npm run shot -- --module terrain --preset overview` | Screenshot of one module. Needs the dev server running |

The ones that play the game need a browser: run `npx playwright install chromium` once.

Every module also has a showcase you can open on its own, for example
`http://127.0.0.1:5173/?module=animals&preset=overview`.

Lint, build and the simulation, animal and park file tests run on every pull request.

## Known limitations

- **Only tested in Chromium** (the engine of Chrome and Edge). Firefox and Safari are untested; reports are welcome.
- **Desktop only.** There is no touch or small-screen layout.
- **Frame rate hasn't been measured across graphics cards.** Reports are very welcome.
- **Visual rough edges.** Trucks turn round on the spot and appear and vanish at the gate, animals drink across the river
  fence, and all truck guests share one body model. A few boulders cling to steep cliff faces.
- **Births and deaths are easy to miss.** Newborns arrive full-size, and an animal that dies simply disappears.

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/sandrajovicevic/SimSafari/issues). For a bug, please
include your browser, graphics card, quality setting, seed and the steps to reproduce it.

For code changes:

1. Read [ARCHITECTURE.md](ARCHITECTURE.md) and the README of the module you want to change.
2. Create a branch and keep the change to one module where you can.
3. Run the lint and the tests above, and look at the result in the game.
4. Open a pull request that says what changed, with a screenshot for anything visual.

New assets must be CC0 or CC BY and listed in [docs/ASSETS.md](docs/ASSETS.md).

## Credits

- **Animal, vehicle and people models:** [vinish.dev](https://vinish.dev/free-3d-models),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), modified for this game.
- **Textures, plant scans and boulders:** [Poly Haven](https://polyhaven.com/), CC0.
- **Engine:** [Three.js](https://threejs.org/), MIT.
- **Inspiration:** *SimSafari* (Maxis, 1998).

Every file's author, source and changes are listed in [docs/ASSETS.md](docs/ASSETS.md).

## Licence

The code is released under the [MIT licence](LICENSE): you may use, change and share it if you keep the copyright notice.
The licence does not cover third-party assets. Those keep their own licences, listed in [docs/ASSETS.md](docs/ASSETS.md).

*SimSafari* and *Maxis* are trademarks of their respective owners and are used here only to describe the inspiration for
this project.
