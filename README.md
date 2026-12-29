# Osprey — V-22 flight simulator

A mobile flight simulator of the V-22 Osprey tiltrotor. Tilt your phone to steer. The on-screen stick is the fallback control.

Built for a folding phone: it fits both the narrow cover screen and the wide inner screen.

**Play online:** https://xz64uj777.github.io/osprey/

## Deploy

Every push to `main` builds the game and deploys it to GitHub Pages with GitHub Actions (`.github/workflows/deploy.yml`). You can also start the workflow by hand from the Actions tab.

The workflow runs `npm ci`, builds with `npm run build -- --base=/osprey/`, and publishes `dist/`. The live site uses HTTPS, so tilt controls work on a phone.

## Play

Needs Node.js 24 or newer (including the built-in test runner).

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

- **Tilt** your phone to roll and pitch. Tilt is the default mode. If the tilt drifts, tap **ZERO TILT** on the tilt panel to set the current hold as neutral.
- If tilt is not available, use the **touch stick** on the left. Tap **USE TILT** to switch back.
- **Power** is a self-centering toggle: hold **+** or **−** to add or cut thrust. When you let go, the toggle returns to center.
- **Nacelles**: drag the nacelle bar left or right to set the gradual tilt target between **FWD 0°** and **VTOL 90°**. You can also tap the **FWD**, **CONV** and **VTOL** presets for an automatic conversion.
- **Yaw**: tap the left or right edge bar to turn; tap the same bar again to stop.
- **Camera**: tap **CAM** (or press **C**) to cycle **CHASE**, **COCKPIT**, **WIDE**, **ORBIT** and **TOP**. In **ORBIT**, drag the open view to look around the aircraft. Double-tap the open view to re-center the camera in any view.
- **Gear** is in the top bar.

## Options (pause menu)

Tap **II** to pause and open the options. Here you can change:

- **Steering** — tilt or touch stick.
- **Tilt sensitivity** — low, standard or high.
- **Nacelle sensitivity** — low, standard or high. This sets how far a drag on the nacelle bar moves the nacelles. At **STD**, one full bar width of drag sweeps 0–90°.
- **Tilt calibration** — tap **ZERO TILT** to set the current hold position as neutral. You can also do this in flight with the **ZERO TILT** button on the tilt panel.

The game saves the steering mode, both sensitivities and the tilt neutral point on your device. They load again on your next visit.

Keyboard keys work on a desktop for testing: arrow keys or WASD to steer, Q/E for yaw, R/F for power, 1-3 for nacelle presets, T to re-center tilt, G for gear, C for camera.

## Operations
- **Coastal Supply:** deliver crates at the depot, return to base.
- **Field Medevac:** collect a patient at the clinic and transfer at base.
- **Offshore Shift:** land on a sea platform, exchange crew, return.
- **Ridge Evacuation:** pick up hikers at a ridge outpost, transfer at clinic.
- **Island Lifeline:** night supply run and return.
- **Vessel Recovery:** land on the moving research vessel, transport patient to clinic.
- Hover Practice and Free Flight remain available.

Contracts require a settled landing within the marked landing site, followed by a timed ground transfer. Earn credits, unlock sites through earlier contracts, maintain the airframe, monitor fuel and refuel at base while parked at low power. Fuel and wear use game rules. Continue an interrupted flight from the mission menu; the simulator saves every 15 seconds and on pause. Optional VTOL assist maintains altitude and damps drift; manual power or conversion cancels it. Pause for graphics quality; FPS and fuel are shown in the HUD.

Run `npm test` for automated operation-rule checks, and `npm run build` for the type check and production bundle.

## Project files

- `index.html` — menu and HUD markup
- `src/main.ts` — game flow, HUD, input, cameras
- `src/operations.ts` — contract definitions, landing validation, economy, fuel and assist helpers
- `src/physics.ts` — flight model
- `src/aircraft.ts` — V-22 model
- `src/world.ts` — terrain, pads, gates
- `src/tilt.ts` — tilt controls
- `src/audio.ts` — sound
- `src/style.css` — styles
