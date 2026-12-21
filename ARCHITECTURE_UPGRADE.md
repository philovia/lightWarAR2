# Light Wars AR — Camera Tracking Architecture Addendum

## Data flow

1. The existing join flow creates a server-assigned WebSocket session ID and
   places the session in a room.
2. A participant requests a short-lived pairing code. The server stores the
   code against that session and room.
3. A second session in the same room claims the code. The server verifies
   membership, expiry, and that the claimant is not the token owner.
4. The camera owner selects one locally detected pose. This mapping remains
   local to that browser tab.
5. MediaPipe processes the existing camera video locally. The renderer draws
   landmarks only for the selected paired pose.
6. Existing server `PLAYER_STATE` / `STATE` messages update the overlay's HP,
   team, and callsign. Camera detections never emit combat or damage messages.

## Trust boundaries

- Server owns room membership, pairing token issuance/validation, player IDs,
  HP, damage, and match outcomes.
- Browser owns camera frames, pose landmarks, and the local pose-to-player
  selection.
- A six-digit pairing token is one-use, room-scoped, and short-lived.
- The existing project does not provide authenticated accounts; pairing proves
  a same-room WebSocket session association, not a real-world civil identity.

## Coordinate systems

- Pose landmarks are normalized 2D image coordinates and are drawn in screen
  space with `object-fit: cover` compensation.
- No metric depth is inferred from 2D landmarks.
- Existing multiplayer opponent positions remain in the server-owned virtual
  battlefield coordinate system.
- No cross-device physical-world anchor alignment is claimed.

## WebXR lifecycle

- Before requesting `immersive-ar`, the fallback `getUserMedia` tracks are
  stopped.
- Pose inference pauses while WebXR owns the camera.
- On XR cleanup, the fallback camera is reacquired and local tracking resumes
  if permission and model initialization remain available.
