# Light Wars AR — Multiplayer Human PvP Upgrade

This is an incremental upgrade of the supplied Express + native `ws` application. It keeps the existing single-page Vanilla JavaScript client, legacy Canvas renderer code (disabled as a gameplay entry path), WebXR module, PostgreSQL adapter, and Railway deployment model.

## What this version implements

### Multiplayer and combat

- Keeps the existing room join/leave flow, host handover, room isolation, roster broadcasts, and native WebSocket transport.
- Assigns each player a server-owned spawn slot in a room-local virtual battlefield (default radius: 4 virtual metres).
- Each spawn faces the battlefield center. Players should physically point their phone toward the center when joining and use **Recenter** to calibrate their local heading.
- Synchronizes each player's position, spawn heading, aim, HP, shield, weapon, and alive state.
- Resolves human PvP shots on the server using the shooter's accepted aim, the server-owned player positions, range, team rules, and a 3D angular hit-volume test. Client-supplied target IDs are not accepted as proof of a hit.
- Keeps server-authoritative cooldowns, damage, shield interaction, kills, score, elimination, respawn, and match-end decisions.
- Adds **Last Player Standing**. Eliminated players cannot shoot and do not respawn in this mode.
- Free For All and Team Battle use a configurable respawn delay (default 3.5 seconds). Team Battle blocks friendly fire.
- Sends the new `PLAYER_STATE` event while retaining the legacy `STATE` event for compatibility.

### Frontend and AR

- Preserves the lobby, landscape gate, weapon selector, combat controls, sounds, tracer effects, and weapon renderer assets. Gameplay entry and aiming are gated to Immersive AR; camera/gyro/touch gameplay fallback is disabled.
- Adds deaths/alive status and Last Player Standing selection.
- Retains the legacy Canvas opponent renderer in source, but it is not an available gameplay mode under the mandatory Immersive AR gate.
- Adds lightweight procedural humanoid holograms and health bars to the WebXR scene.
- Keeps practice drones as local practice targets. A local drone hit is not treated as a PvP hit; the server independently resolves human-player combat.
- Uses a first-orientation calibration baseline. For consistent shared headings, players must face the battlefield center before tapping Recenter.

### PostgreSQL

- Preserves the existing player, match, and match-player tables and leaderboard behavior.
- Adds migration `002_pvp_stats.sql` for the player `losses` counter.
- Keeps match-result persistence transactional. Aim and position updates are not written to PostgreSQL.

## Important spatial limitations

This is a **shared virtual battlefield**, not shared physical-world AR tracking.

- The server assigns fixed virtual spawn positions. This version does not track real-world walking, GPS positions, body pose, or physical room geometry.
- Device orientation is calibrated relative to the player's spawn-facing direction. The calibration assumes the player points the phone toward the center; compass drift and device-specific sensor behavior can still affect aiming.
- WebXR renders the virtual opponents relative to the local AR reference space. It does not create a shared AR anchor across separate phones.
- Physical-world occlusion and line-of-sight are not implemented. A 3D virtual hit-volume/range test is not proof that a real object does not block the shot.
- The current fixed spawn slots are intended as the first multiplayer spatial model. Server-authoritative movement, shared AR anchors, and spatial relocalization require a separate implementation and device testing.
- Callsigns are not authenticated identities. This is not a complete anti-cheat system.

Do not describe the game as physically tracking players or as production-certified until those capabilities have been implemented and tested.

## Project layout

```text
index.html
server.js
webxr-ar.js
db.js
migrations/
  001_initial.sql
  002_pvp_stats.sql
package.json
railway.json
.env.example
README.md
```

## Local setup

Requirements: Node.js 18+.

```bash
npm install
cp .env.example .env   # optional; configure DATABASE_URL if persistence is wanted
npm start
```

Open `http://localhost:8080` and check `GET /health`.

## Environment variables

| Variable                    | Default | Purpose                                                                |
| --------------------------- | ------: | ---------------------------------------------------------------------- |
| `PORT`                      |  `8080` | HTTP/WebSocket listener port; Railway supplies this automatically.     |
| `MAX_ROOMS`                 |   `200` | Maximum in-memory rooms.                                               |
| `MAX_PLAYERS_PER_ROOM`      |     `6` | Room capacity; server clamps this to 2–12.                             |
| `MATCH_DURATION_SEC`        |   `180` | Timed match duration.                                                  |
| `RESPAWN_DELAY_MS`          |  `3500` | FFA/Team Battle respawn delay; minimum 1000 ms.                        |
| `BATTLEFIELD_RADIUS`        |     `4` | Radius of the room-local virtual spawn ring.                           |
| `DATABASE_URL`              |   unset | PostgreSQL connection string; persistence is disabled when unset.      |
| `PGSSLMODE`                 |   unset | Set to `require` when your PostgreSQL provider requires SSL.           |
| `PGSSL_REJECT_UNAUTHORIZED` | `false` | Set to `true` to enforce certificate verification when SSL is enabled. |
| `PG_POOL_MAX`               |     `5` | PostgreSQL connection-pool maximum.                                    |

## Railway deployment

1. Update the existing repository/service with this project folder's contents; do not create a replacement Railway service.
2. Keep Nixpacks, `npm start`, `/health`, and the existing `PORT` behavior.
3. Keep the existing Railway PostgreSQL `DATABASE_URL` reference if persistence is enabled.
4. Deploy, then verify `/health` reports `ok: true`. `dbEnabled: true` indicates the schema and migrations initialized successfully.
5. Test WebSocket multiplayer from at least two separate devices. Use HTTPS for camera access and supported WebXR devices.

The existing `railway.json` remains unchanged.

## Verification

```bash
npm run check
node --check db.js
cp webxr-ar.js /tmp/webxr-ar.mjs && node --check /tmp/webxr-ar.mjs
```

Manual checks:

1. Join the same room from two devices; confirm each sees the other player's callsign and health.
2. Join separate rooms; confirm state does not leak between rooms.
3. Face the virtual center on both devices and tap Recenter; test aiming at the opponent's hologram.
4. Fire with each weapon and verify server-confirmed HP changes.
5. Verify Team Battle friendly-fire prevention.
6. Verify elimination, disabled firing while eliminated, and timed respawn in FFA/Team Battle.
7. Verify no respawn and correct winner in Last Player Standing.
8. Disconnect/reconnect and verify host handover and roster updates.
9. Test mandatory WebXR entry/exit, landscape gate, combat controls, and cleanup on supported devices. Optional local body tracking can run only after XR ends and only with explicit consent.
10. Verify `/health`, `/api/leaderboard`, database migration status, and Railway logs.

Syntax checks are not a substitute for two-device gameplay, WebXR, database, or production load testing. Those tests have not been performed in this delivery environment.

## Full-body PvP hit detection

PvP shots are now resolved on the server against multiple humanoid hit volumes rather than a single player-center point. Valid hit areas include the head, upper/lower body, both arms, both legs, and the smartphone held in the right hand. The nearest intersected hit volume within the selected weapon's maximum range receives the weapon's normal server-authoritative damage. Team Battle still rejects friendly-fire targets.

The WebXR hologram now includes legs and a visible phone prop. A confirmed hit briefly flashes the opponent hologram; an eliminated opponent remains visible and falls into a downed pose until respawn. The Canvas fallback also draws the held-phone prop. Hit notifications identify the struck body area and HP damage.

This is virtual hit-volume collision, not physical-body recognition or camera-based real-world tracking.

## Local camera-based body tracking (incremental upgrade)

The optional `person-tracking.js` module uses MediaPipe Tasks Vision Pose Landmarker
in the browser. Players must explicitly enable the body-tracking consent checkbox in the lobby; camera access for the existing game view does not automatically enable pose inference. It processes the existing `#camera-video` stream locally, detects
up to four poses, and renders a cyan/teal skeletal hologram only after a player
session has been explicitly paired. Raw camera frames and pose landmarks are not
sent to the server or persisted.

### Pairing workflow

1. Both participants join the same room.
2. The player who will be recognized physically taps **MY CODE** on their device.
   The server issues a one-time, room-scoped six-digit pairing token that expires
   after 60 seconds.
3. The camera owner enters the code and taps **PAIR**.
4. The server verifies both WebSocket sessions are members of the same room and
   returns the target's server-issued session ID and current game metadata.
5. The camera owner selects the matching detected person. Only that local pose
   receives the callsign/HP overlay.
6. Either participant can revoke the association; disconnecting either session
   also invalidates the pairing.

This is explicit session pairing, not account authentication. Callsigns and
WebSocket sessions in the baseline are not durable authenticated identities.
The pairing mechanism prevents arbitrary local pose-to-player assignment without
a same-room, short-lived server-issued token, but it is not a replacement for
an account/login system or a complete anti-cheat system.

### Camera, depth, and WebXR limitations

- Pose inference runs only in the post-XR optional local camera-tracking mode and is capped at an
  adaptive-friendly 9 inference frames per second, with up to four detected poses. It is not a gameplay fallback.
- MediaPipe Pose Landmarker supplies normalized 2D image landmarks. The overlay
  is therefore a screen-space skeleton, not a measured 3D body mesh.
- This implementation does not claim physical depth, room-scale coordinates,
  occlusion, shared anchors, or real-world hit registration.
- Generic WebXR immersive AR does not expose camera frames to ordinary page
  JavaScript on all browsers. Pose tracking pauses during immersive WebXR. The optional
  camera stream is reacquired after XR ends only when the user explicitly enabled tracking consent.
- A browser/device-specific WebXR camera access extension would require a
  separately tested adapter; it is not assumed here.
- If GPU model initialization fails, the module retries with CPU. If model
  loading or camera permission fails, optional body tracking is unavailable; mandatory Immersive AR gameplay remains separate.

### Runtime dependencies

The pose module loads MediaPipe Tasks Vision and the Pose Landmarker model from
jsDelivr and Google-hosted model assets at runtime. A production deployment
should pin and self-host these assets if offline availability, supply-chain
control, or strict CSP requirements apply.

### Verification

Run `npm install` and `npm run check`. Syntax checks validate JavaScript parsing
only. They do not validate browser camera permissions, model download/CORS,
GPU delegate compatibility, WebXR camera behavior, real-world pose quality,
pairing under network failure, or mobile frame rate. Those require HTTPS browser
and physical-device testing.

## Mandatory Immersive AR and WebSocket recovery

- Gameplay entry is gated by a successful `immersive-ar` WebXR session. The ordinary camera/gyro/touch gameplay entry button has been removed; unsupported devices receive a blocking error rather than a fallback gameplay mode.
- The server rejects room joins whose tracking mode is not `webxr-ar`. This is a client-mode gate, not cryptographic proof that a browser has a physical AR camera session; a modified client can still spoof application messages.
- WebSocket ownership is independent of the XR renderer. Starting or ending an XR session does not create or close the room socket. The server also blocks combat/aim updates while the player reports XR inactive.
- The client maintains one socket, one reconnect timer, a 1-second exponential-backoff base, a 30-second cap, randomized jitter, a 10-second stable-connection reset, and a 12-attempt automatic retry ceiling. Returning the tab to the foreground or re-entering AR permits another retry.
- The server sends native WebSocket ping frames every `WS_HEARTBEAT_INTERVAL_MS` (default `25000`) and terminates a connection after `WS_HEARTBEAT_TIMEOUT_MS` (default `60000`) without a pong.
- Unexpected disconnects retain the player record for `PLAYER_RECONNECT_GRACE_MS` (default `60000`, clamped to 30–60 seconds). Reconnection uses a random server-issued bearer credential; only its SHA-256 hash is stored server-side. The credential expires after one hour, rotates after successful resume, and retains a 45-second previous-token overlap to tolerate a lost resume acknowledgement. It returns the authoritative player, roster, and match snapshot.
- Credentials are held in browser `sessionStorage` to support a same-tab refresh. Treat them as secrets. They are not logged and are not written to PostgreSQL.
- `/health` exposes a process `serverInstanceId` and disconnected-player count. A Railway process restart destroys in-memory rooms and credentials; the next resume is rejected and the client must start a new match. This implementation does not claim match recovery across process restarts.

### Networking environment variables

| Variable                    | Default | Purpose                                                      |
| --------------------------- | ------: | ------------------------------------------------------------ |
| `WS_HEARTBEAT_INTERVAL_MS`  | `25000` | Server WebSocket ping cadence                                |
| `WS_HEARTBEAT_TIMEOUT_MS`   | `60000` | Maximum time without a pong before terminating that socket   |
| `PLAYER_RECONNECT_GRACE_MS` | `60000` | Temporary player-session retention; clamped to 30–60 seconds |

### Verification commands

```bash
npm install
npm run check
npm run test:ws
```

`test:ws` is an automated two-client smoke test for initial joins, duplicate JOIN idempotency, a simulated transport interruption, same-session recovery, peer continuity, application latency ping/pong, and rejection of non-WebXR join modes. It does not replace physical-device XR tests, six-player load tests, long-duration tests, or Railway restart tests.
