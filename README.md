# Light Wars AR — Existing Railway Project Upgrade

This is an incremental upgrade of the supplied Express + native `ws` project. It keeps the existing single-page Vanilla JS client and its Canvas renderer as the compatibility path; it does not replace the Railway service or the WebSocket protocol.

## Existing functionality retained

- Express HTTP server and native WebSocket (`ws`) transport.
- `/health` endpoint, `PORT` environment variable, `0.0.0.0` binding, Nixpacks, and `npm start`.
- 200-room and 6-player defaults (configurable through environment variables).
- Existing lobby, landscape gate, camera video, gyro permission request, touch-drag aiming, recenter, and mobile HUD.
- Blaster Rifle, Heavy Scatter, Rapid Carbine, and Arc Pulse configuration, reload, recoil, synthesized audio, muzzle flashes, and tracer rendering.
- Room join/leave, host handover, peer synchronization, cooldown enforcement, and server-calculated damage/score.

## What changed

### 1. WebXR / Three.js module

`webxr-ar.js` adds a real `immersive-ar` session request, hit-test source, surface reticle, procedural 3D drone placement, animated shields, raycast firing at locally placed practice drones, and session cleanup. It is loaded as a separate ES module and uses Three.js from jsDelivr. The existing Canvas renderer remains the fallback for browsers without immersive WebXR. During an active XR session, the Canvas draw loop is paused while WebSocket aim updates continue.

WebXR hit-test support depends on the browser/device (typically supported Android Chrome devices with ARCore). iOS devices continue to use the existing camera/gyro/touch fallback. The AR practice drones are currently local visual targets; they are not yet authoritative, shared world-anchored targets across multiple players.

### 2. Game mode selection

The lobby now selects `Free For All`, `Team Battle`, `Solo Training`, or `Survival` and sends the selected mode separately from the team. Team selection is shown only for Team Battle. The server already had mode state and AI target-wave foundations; this upgrade connects the lobby selection to those server modes. Survival mode now periodically applies server-side AI damage and broadcasts survival damage events. Solo Training and Survival AI target hits are resolved on the server using server-side target health and weapon damage.

### 3. Multiplayer hardening

- Room capacity and room-count limits are configurable while preserving the original defaults.
- Basic per-connection message-rate limiting and state-update throttling were added.
- Client-reported shot direction is checked against the last accepted server aim state before hit evaluation.
- Server remains authoritative for cooldown, AI target health, player damage, kills, and score.

This is not a complete anti-cheat solution. Aim is still client-originated, and the current game represents player positions as angular aim coordinates rather than world-space positions. True range and line-of-sight checks require a server-authoritative world-space movement/position model, which the original protocol does not contain.

### 4. PostgreSQL persistence

- `db.js` adds optional PostgreSQL support using `DATABASE_URL` and `pg`.
- `migrations/001_initial.sql` creates player profile/statistics, match, and match-player tables.
- Match persistence uses a transaction. The leaderboard endpoint returns an empty list when the database is not configured.
- If PostgreSQL is unavailable during startup, the game server still starts in non-persistent mode.

Player identity is currently based on a sanitized display name/callsign. There is no account authentication, secure identity provider, achievements engine, or account recovery flow in this upgrade. Do not treat callsigns as verified identities.

## Files

```text
index.html                 Existing client, updated mode selection and AR controls
webxr-ar.js                Three.js WebXR session, hit test, 3D practice drones
server.js                  Existing Express/ws server, updated validation and modes
db.js                      Optional PostgreSQL adapter
migrations/001_initial.sql PostgreSQL schema migration
package.json               Adds pg dependency and syntax-check script
railway.json               Preserved Nixpacks/npm start/health check settings
.env.example               Environment variable template
README.md                  This guide
```

## Local setup

1. Use Node.js 18 or newer.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` only if you have a PostgreSQL database.
3. Install dependencies with `npm install`.
4. Start with `npm start`.
5. Open `http://localhost:8080` and verify `GET /health`.

For immersive AR, deploy over HTTPS and test on a compatible Android device/browser. Three.js is loaded from jsDelivr at runtime, so the browser needs access to that CDN. If that dependency should be self-hosted, vendor the matching Three.js module and update the import in `webxr-ar.js`.

## Railway deployment

1. Commit the contents of this folder into the existing GitHub repository/service that Railway already deploys. Keep the same Railway project, service, domain, and environment.
2. Ensure the service root directory points to this project root.
3. Railway should continue using Nixpacks and `npm start`; `railway.json` remains unchanged.
4. If using Railway PostgreSQL, add the PostgreSQL service reference variable `DATABASE_URL` to the existing game service. No separate game service is required.
5. Deploy and check `https://YOUR-EXISTING-DOMAIN/health`. A `dbEnabled:false` response means the server is running without an active database connection; `dbEnabled:true` means the database initialized.
6. Test WebSocket play from two separate devices/browsers. For AR, test the immersive session on a supported device after HTTPS deployment.

## Verification commands

```bash
npm install
npm run check
node --check db.js
```

Manual regression checks:

- Join the same room from two clients; verify roster count and host handover after disconnect.
- Join separate rooms and verify room isolation.
- Test each weapon's switching, cooldown, ammo, reload, and firing feedback.
- Test FFA and Team Battle damage/score; verify teammates cannot damage each other in Team Battle.
- Test Solo Training AI target hits and wave respawn.
- Test Survival AI damage, HP updates, and wave progression.
- Test portrait gate, landscape lock, camera permission, gyro permission, touch aiming, and recenter.
- Test WebXR entry, surface reticle, target placement, firing at placed practice drones, and exit/session-end cleanup.
- Verify `/health`, `/api/leaderboard`, and Railway logs.

## Known remaining work before calling this production-ready

This delivery is a substantial integration baseline, not a certification that every requested production feature is complete. The following still require implementation and device/load testing:

- Shared, server-authoritative world-space AR anchors and synchronized 3D targets/projectiles between players.
- Server-side physical range and line-of-sight validation; current combat uses angular targeting.
- Authenticated player accounts, achievements, match-history UI, profile/settings UI, and a polished leaderboard/results interface.
- Dedicated AI behavior/attack patterns, difficulty balancing, and formal Survival match termination/results.
- Reconnection state restoration and session identity beyond a display name.
- Automated browser/device tests, WebSocket load tests, mobile profiling, and production Railway verification.

Do not represent these remaining items as implemented until their code and tests exist.
