# Osprey — V-22 flight simulator

A mobile flight simulator of the V-22 Osprey tiltrotor. Tilt your phone to steer. The on-screen stick is the fallback control.

Built for a folding phone: it fits both the narrow cover screen and the wide inner screen.

## Play

Needs Node.js 18 or newer.

```bash
npm install
npm run dev
```

Open the URL on the phone. Tilt controls need HTTPS (or localhost) on a phone. Use an HTTPS link to the dev server, or host the build on a site with HTTPS.

Build a static copy:

```bash
npm run build
npm run preview
```

The built files go in `dist/`.

## How to fly

- **Tilt** your phone to roll and pitch. Tap **ZERO TILT** to set a new neutral position. Tilt is the default mode.
- If tilt is not available, use the **touch stick** on the left. Tap **USE TILT** to switch back.
- Use the **POWER** buttons for throttle.
- Use the nacelle presets: **VTOL**, **CONV**, **FWD**.
- Use the **YAW** buttons for rudder.
- **Gear** and **camera** buttons are in the top bar.

Keyboard keys work on a desktop for testing: arrow keys or WASD to steer, Q/E for yaw, Shift/Ctrl for power, 1-3 for nacelle presets, C for camera.

## Missions

- **CHECKRIDE** — climb out, move the nacelles forward, pass Gate Alpha, then land on Pad 01.
- **HOVER TRIAL** — hold a stable hover over Pad 01, then touch down gently.
- **COAST RUN** — fly the nacelles forward and pass three gates.
- **FREE FLIGHT** — fly with no limits.

## Project files

- `index.html` — menu and HUD markup
- `src/main.ts` — game flow, missions, HUD, input, cameras
- `src/physics.ts` — flight model
- `src/aircraft.ts` — V-22 model
- `src/world.ts` — terrain, pads, gates
- `src/tilt.ts` — tilt controls
- `src/audio.ts` — sound
- `src/style.css` — styles
