# Light Wars AR — Upgrade Verification Report

## Implemented in this delivery

- Dedicated MediaPipe Pose Landmarker browser module.
- Local multi-pose inference (configured for up to four people).
- Screen-space cyan skeletal overlay with head, torso, arms, legs, wrists, ankles,
  and foot landmark connections where visible.
- Explicit same-room six-digit pairing tokens, generated server-side and expiring
  after 60 seconds.
- Manual selection of the detected person after server verification.
- Callsign, team-colored tracking, and live HP label for the selected paired pose.
- Tracking stop/revoke control.
- Automatic pairing invalidation when either WebSocket participant disconnects.
- WebXR fallback camera stream is stopped before immersive AR camera ownership
  and restarted after immersive session cleanup.
- Existing Express, WebSocket, PostgreSQL, game modes, weapons, and Railway
  deployment files are retained.

## Syntax verification

Run `npm run check` in the project folder. This checks the server and database
CommonJS files and parses the WebXR and person-tracking ES modules.

## Not verified in this environment

- Physical camera permissions or MediaPipe model download on a real browser.
- GPU delegate support on target Android/iOS devices.
- Multi-person tracking quality, occlusion recovery, or sustained mobile FPS.
- WebXR session entry/exit on a physical AR-capable device.
- Full end-to-end pairing with two physical devices.
- Production Railway deployment or concurrent-player load.

## Known technical constraints

- MediaPipe pose detections are local screen-space estimates; this implementation
  does not calculate reliable metric depth or 3D world coordinates.
- PoseLandmarker does not provide durable person identity. The implementation
  uses short-lived local centroid association and requires explicit manual
  selection after pairing; crowded-scene identity continuity needs field testing.
- Existing callsigns are not authenticated account identities.
- Generic immersive WebXR camera access is not assumed. Pose inference pauses
  while immersive AR owns the camera; the existing virtual multiplayer rendering
  remains available.
- The server's current combat hit validation continues to use its existing
  virtual battlefield positions and hit volumes. Camera detection does not
  modify HP and is not used as physical-world hit proof.
