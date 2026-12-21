# Light Wars AR — baseline and upgrade audit

## Existing systems retained

- Express HTTP server, `/health`, static serving, and native `ws` transport.
- In-memory room management, host handover, join/leave broadcasts, and configurable room limits (default 200 rooms / 6 players).
- Existing lobby, camera video, landscape gate, device-orientation tracking, touch-drag fallback, recenter control, and mobile HUD.
- Blaster Rifle, Heavy Scatter, Rapid Carbine, and Arc Pulse definitions and existing client-side ammunition, reload, recoil, sound, muzzle flash, and tracer effects.
- PostgreSQL player profiles, match history, match-player statistics, and leaderboard query.
- WebXR immersive AR lifecycle, hit-test reticle, procedural practice drones, weapon model, and session cleanup.
- Railway Nixpacks configuration, `npm start`, `/health`, and `PORT` behavior.

## PvP additions in this upgrade

- Server-assigned room-local 3D spawn positions and center-facing spawn headings.
- Player state synchronization includes position, spawn heading, world aim, HP, shield, weapon, team, and alive status.
- Server-side 3D virtual hit-volume and range validation; client target IDs are not trusted for human PvP.
- Server-authoritative HP, damage, shield absorption, kills, score, elimination, respawn, and Last Player Standing winner selection.
- New `PLAYER_STATE` and `PLAYER_POSITION` messages with legacy `STATE` compatibility; `PLAYER_AIM` is accepted as an aim-state alias.
- Canvas opponent silhouettes and WebXR procedural humanoid holograms with health bars and team colors.
- Incremental `002_pvp_stats.sql` migration adds persistent player losses.

## Not implemented / requires further work

- Physical player tracking, shared AR anchors, relocalization, real-world body tracking, and physical-world occlusion.
- Server-authoritative walking/movement. Players currently occupy fixed server-owned spawn slots.
- Authenticated accounts, durable identity, reconnection state restoration, achievements, and complete anti-cheat.
- Two-device AR validation, mobile performance profiling, WebSocket load testing, and production Railway verification.

Syntax checks have been run for the server, database adapter, inline browser script, and WebXR module. No physical-device or production tests are claimed.

## Camera tracking upgrade integration notes

- Added `person-tracking.js` as a separate browser module; it consumes the
  existing `#camera-video` stream and draws to a dedicated `#pose-overlay`.
- Added a separate opt-in body-tracking consent checkbox, tracking panel, and explicit six-digit pairing workflow.
- Added room-scoped, one-time pairing tokens to the existing native WebSocket
  server. Tokens expire after 60 seconds and are tied to the server-assigned
  session that generated them.
- Pairing is restricted to two sessions in the same room. Active pairing is
  revoked when either participant leaves or explicitly revokes it.
- The paired person's callsign, team, and HP are rendered only on the local
  camera overlay. HP refreshes from existing server state messages.
- No camera frames, landmarks, or body images are transmitted or persisted.
- `db.js`, the SQL schema/migrations, PostgreSQL behavior, and `railway.json`
  remain unchanged.
- This does not add persistent authenticated accounts. The existing session
  identity limitation remains.
- Screen-space pose skeletons are implemented; true 3D depth/body reconstruction,
  physical occlusion, shared anchors, and physical-world hit testing remain out
  of scope because the existing browser APIs do not provide those guarantees.
