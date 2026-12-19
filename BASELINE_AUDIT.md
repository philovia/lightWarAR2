# Baseline audit — supplied Light Wars AR source

This audit records the supplied source before the upgrade. It is a source-code inventory, not a claim that every feature has passed device testing.

## Baseline checklist

- [x] Express HTTP server with `/health` and static-file serving.
- [x] Native `ws` WebSocket server and in-memory room map.
- [x] 200-room and 6-player limits in the original server.
- [x] Host handover and peer join/leave broadcasts.
- [x] Four weapon definitions and client-side ammo/reload/audio/visual feedback.
- [x] Server-side weapon cooldown and damage/score calculation.
- [x] Camera video element, `getUserMedia`, WebXR support detection, gyro permission, touch-drag aim.
- [x] Landscape gate, HUD, lobby, recenter, reload, shield, fire, weapon selector.
- [ ] Actual immersive WebXR session, hit testing, and surface placement — not present in supplied source; added as a new module in this upgrade.
- [ ] Database module — original `server.js` required `./db` and called `initDb()` but no `db.js` was included in the supplied files.

## Original HTML IDs

- `ar-canvas`
- `btn-fire`
- `btn-join`
- `btn-lobby`
- `btn-lock-landscape`
- `btn-recenter`
- `btn-reload`
- `btn-shield`
- `camera-video`
- `feed`
- `gun-bar`
- `hit-flash`
- `hud-ammo`
- `hud-gun`
- `hud-hp`
- `hud-kills`
- `hud-players`
- `hud-room`
- `hud-score`
- `inp-name`
- `inp-relay`
- `inp-room`
- `landscape-gate`
- `lobby`
- `lobby-err`
- `lock-status`
- `net-dot`
- `net-label`
- `reticle`
- `sel-gun`
- `sel-mode`

## Original CSS classes

- `btn-mini`
- `card`
- `controls`
- `ctrl`
- `dot`
- `err`
- `grid-2`
- `gun-btn`
- `hud-top`
- `muted`
- `pill`
- `primary`
- `rotate-icon`
- `row`

## Original client functions

- `angleDiff()`
- `connectRelay()`
- `drawFirstPersonGun()`
- `drawProjectile3D()`
- `fire()`
- `initTracking()`
- `loop()`
- `playEquipSound()`
- `playRealGunSound()`
- `playReloadSound()`
- `project3D()`
- `pushFeed()`
- `reload()`
- `requestLandscapeLock()`
- `resize()`
- `resolveWsUrl()`
- `setGun()`
- `setNetStatus()`
- `spawnSparks()`
- `spawnTracerBurst()`
- `syncOrientation()`
- `unlockAudio()`
- `updateHud()`

## Original browser event types

- `change`
- `click`
- `close`
- `deviceorientation`
- `message`
- `open`
- `orientationchange`
- `pointercancel`
- `pointerdown`
- `pointermove`
- `pointerup`
- `resize`

## WebSocket message type strings found in original client/server

- `ROOM_INFO`
- `STATE`
- `ai_hit`
- `error`
- `hit`
- `join`
- `joined`
- `match_end`
- `mode_state`
- `peer_joined`
- `peer_left`
- `profile_data`
- `shoot`
- `shot`
- `state`

## Original weapon parameters

| Weapon | Magazine | Client reload | Client cooldown | Pellets | Damage |
|---|---:|---:|---:|---:|---:|
| Blaster Rifle | 12 | 900 ms | 190 ms | 1 | 25 |
| Heavy Scatter | 6 | 1350 ms | 620 ms | 6 | 12 per pellet |
| Rapid Carbine | 24 | 1050 ms | 145 ms | 1 | 14 |
| Arc Pulse | 8 | 1200 ms | 460 ms | 1 | 35 |

The server weapon cooldowns and hit damage are independently configured in `server.js`; the values are retained from the supplied implementation.
