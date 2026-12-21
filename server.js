const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const express = require("express");
const WebSocket = require("ws");
const db = require("./db");

const PORT = Number(process.env.PORT) || 8080;
const MAX_ROOMS = Math.max(1, Number(process.env.MAX_ROOMS) || 200);
const MAX_PLAYERS_PER_ROOM = Math.max(
  2,
  Math.min(12, Number(process.env.MAX_PLAYERS_PER_ROOM) || 6)
);
const MAX_MESSAGE_BYTES = 4096;
const MATCH_DURATION_SEC = Number(process.env.MATCH_DURATION_SEC) || 180;
const RESPAWN_DELAY_MS = Math.max(
  1000,
  Number(process.env.RESPAWN_DELAY_MS) || 3500
);
const BATTLEFIELD_RADIUS = Math.max(
  3,
  Number(process.env.BATTLEFIELD_RADIUS) || 4
);
const WS_HEARTBEAT_INTERVAL_MS = Math.max(
  5000,
  Number(process.env.WS_HEARTBEAT_INTERVAL_MS) || 25000
);
const WS_HEARTBEAT_TIMEOUT_MS = Math.max(
  WS_HEARTBEAT_INTERVAL_MS * 2,
  Number(process.env.WS_HEARTBEAT_TIMEOUT_MS) || 60000
);
const PLAYER_RECONNECT_GRACE_MS = Math.max(
  30000,
  Math.min(60000, Number(process.env.PLAYER_RECONNECT_GRACE_MS) || 60000)
);
const RECONNECT_TOKEN_TTL_MS = 60 * 60 * 1000;
const SERVER_INSTANCE_ID = crypto.randomBytes(8).toString("hex");

const GUN_SPECS = {
  rifle: {
    cooldownMs: 140,
    damage: 25,
    shieldDamage: 10,
    scoreHit: 15,
    hitRadius: 0.28,
    maxRange: 14,
  },
  scatter: {
    cooldownMs: 520,
    damage: 30,
    shieldDamage: 12,
    scoreHit: 20,
    hitRadius: 0.36,
    maxRange: 8,
  },
  carbine: {
    cooldownMs: 90,
    damage: 14,
    shieldDamage: 6,
    scoreHit: 10,
    hitRadius: 0.25,
    maxRange: 12,
  },
  arc: {
    cooldownMs: 380,
    damage: 35,
    shieldDamage: 18,
    scoreHit: 25,
    hitRadius: 0.33,
    maxRange: 13,
  },
};

const GAME_MODES = new Set([
  "solo-training",
  "ffa",
  "team-battle",
  "survival",
  "last-player-standing",
]);

const app = express();
const publicDir = path.join(__dirname, "public");
const publicIndex = path.join(publicDir, "index.html");
const rootIndex = path.join(__dirname, "index.html");

function resolveClientHtmlPath() {
  if (fs.existsSync(publicIndex)) return publicIndex;
  return rootIndex;
}

const rooms = new Map();
let nextId = 1;

app.get("/health", (req, res) => {
  let totalPlayers = 0;
  let disconnectedPlayers = 0;
  for (const room of rooms.values()) {
    totalPlayers += room.players.size;
    for (const player of room.players.values())
      if (!player.ws) disconnectedPlayers += 1;
  }
  res.status(200).json({
    ok: true,
    game: "light-wars-ar",
    rooms: rooms.size,
    players: totalPlayers,
    disconnectedPlayers,
    serverInstanceId: SERVER_INSTANCE_ID,
    dbEnabled: db.isDbEnabled(),
  });
});

app.get("/api/leaderboard", async (req, res) => {
  try {
    const rows = await db.getLeaderboard(10);
    res.json({ ok: true, persistent: db.isDbEnabled(), leaderboard: rows });
  } catch (error) {
    console.error("[api] leaderboard failed:", error.message);
    res
      .status(503)
      .json({ ok: false, error: "Leaderboard temporarily unavailable." });
  }
});

if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}
app.use(express.static(__dirname));

app.get("*", (req, res) => {
  res.sendFile(resolveClientHtmlPath());
});

const server = http.createServer(app);
const wss = new WebSocket.Server({
  server,
  maxPayload: MAX_MESSAGE_BYTES,
});

function sanitizeRoom(code) {
  return String(code || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 6);
}

function sanitizeName(name) {
  const clean = String(name || "")
    .trim()
    .replace(/[^\w\s-]/g, "")
    .slice(0, 18);
  return clean || "Ranger";
}

function sanitizeTrackingMode() {
  return "webxr-ar";
}

function sanitizeGameMode(mode) {
  if (GAME_MODES.has(mode)) return mode;
  return "ffa";
}

function sanitizeTeam(team, gameMode) {
  if (gameMode === "team-battle") {
    return team === "BRAVO" ? "BRAVO" : "ALPHA";
  }
  if (team === "ALPHA" || team === "BRAVO") return team;
  return "FFA";
}

function sanitizeGun(gun) {
  if (gun && Object.prototype.hasOwnProperty.call(GUN_SPECS, gun)) {
    return gun;
  }
  return "rifle";
}

function createSpawnPosition(index, count) {
  const angle = (Math.PI * 2 * index) / Math.max(2, count) - Math.PI / 2;
  const x = Math.cos(angle) * BATTLEFIELD_RADIUS;
  const z = Math.sin(angle) * BATTLEFIELD_RADIUS;
  // Shared yaw convention: 0 points toward negative Z. Every player spawns facing the center.
  const spawnYaw = Math.atan2(-x, z);
  return { x, y: 0, z, spawnYaw };
}

function getWorldAim(player) {
  return { yaw: player.spawnYaw + player.yaw, pitch: player.pitch };
}

// Server-side humanoid hit volumes. Coordinates are relative to the player's
// feet; the phone hit volume is intentionally included as part of the target.
function getPlayerHitVolumes(player) {
  const facingYaw = player.spawnYaw + player.yaw;
  const c = Math.cos(facingYaw);
  const sn = Math.sin(facingYaw);
  const localVolumes = [
    { part: "head", x: 0, y: 1.42, z: 0, radius: 0.19 },
    { part: "upper-body", x: 0, y: 1.04, z: 0, radius: 0.31 },
    { part: "lower-body", x: 0, y: 0.66, z: 0, radius: 0.27 },
    { part: "left-arm", x: -0.34, y: 0.91, z: 0, radius: 0.16 },
    { part: "right-arm", x: 0.34, y: 0.91, z: 0, radius: 0.16 },
    { part: "left-leg", x: -0.14, y: 0.3, z: 0, radius: 0.17 },
    { part: "right-leg", x: 0.14, y: 0.3, z: 0, radius: 0.17 },
    // Phone held in the player's right hand.
    { part: "phone", x: 0.49, y: 0.96, z: -0.08, radius: 0.17 },
  ];
  return localVolumes.map((volume) => ({
    ...volume,
    worldX: player.x + volume.x * c - volume.z * sn,
    worldY: player.y + volume.y,
    worldZ: player.z + volume.x * sn + volume.z * c,
  }));
}

function intersectAimWithPlayer(shooter, target, aim) {
  const origin = { x: shooter.x, y: shooter.y + 1.35, z: shooter.z };
  const cosPitch = Math.cos(aim.pitch);
  const direction = {
    x: Math.sin(aim.yaw) * cosPitch,
    y: Math.sin(aim.pitch),
    z: -Math.cos(aim.yaw) * cosPitch,
  };
  let nearest = null;
  for (const volume of getPlayerHitVolumes(target)) {
    const toCenter = {
      x: volume.worldX - origin.x,
      y: volume.worldY - origin.y,
      z: volume.worldZ - origin.z,
    };
    const alongRay =
      toCenter.x * direction.x +
      toCenter.y * direction.y +
      toCenter.z * direction.z;
    if (alongRay <= 0 || alongRay > 100) continue;
    const perpendicularSq =
      toCenter.x * toCenter.x +
      toCenter.y * toCenter.y +
      toCenter.z * toCenter.z -
      alongRay * alongRay;
    if (
      perpendicularSq <= volume.radius * volume.radius &&
      (!nearest || alongRay < nearest.distance)
    ) {
      nearest = { distance: alongRay, part: volume.part };
    }
  }
  return nearest;
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function broadcastToRoom(roomCode, payloadObj, excludeId = null) {
  const room = rooms.get(roomCode);
  if (!room) return;
  const raw = JSON.stringify(payloadObj);
  for (const [peerId, entry] of room.players.entries()) {
    if (peerId !== excludeId && entry.ws?.readyState === WebSocket.OPEN) {
      try {
        entry.ws.send(raw);
      } catch (error) {
        console.warn(
          `[ws] broadcast send failed session=${peerId}: ${error.message}`
        );
      }
    }
  }
}

function createAiWave(waveNum, count = 3) {
  const targets = [];
  for (let i = 0; i < count; i++) {
    targets.push({
      id: `ai_w${waveNum}_${i}_${Math.random().toString(36).slice(2, 5)}`,
      yaw: (Math.random() - 0.5) * 1.6,
      pitch: -0.08 + Math.random() * 0.34,
      z: 3.0 + Math.random() * 2.2,
      hp: 40 + waveNum * 12,
      maxHp: 40 + waveNum * 12,
      kind: waveNum % 3 === 0 && i === 0 ? "structure" : "drone",
    });
  }
  return targets;
}

function ensureRoomMatchState(room, code, gameMode) {
  if (!room.match) {
    room.match = {
      gameMode,
      startedAt: Date.now(),
      durationSec: MATCH_DURATION_SEC,
      teamScores: { ALPHA: 0, BRAVO: 0 },
      wave: 1,
      wavesCleared: 0,
      aiTargets:
        gameMode === "solo-training" || gameMode === "survival"
          ? createAiWave(1, gameMode === "solo-training" ? 3 : 4)
          : [],
      finished: false,
      nextAiAttackAt: Date.now() + 3500,
    };
  }
  return room.match;
}

function serializeRoster(room) {
  return Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    team: p.team,
    hp: p.hp,
    shield: p.shield,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    gun: p.gun,
    position: { x: p.x, y: p.y, z: p.z },
    spawnYaw: p.spawnYaw,
    aimYaw: p.spawnYaw + p.yaw,
    aimPitch: p.pitch,
    yaw: p.yaw,
    pitch: p.pitch,
    alive: p.alive,
    isHost: room.hostId === p.id,
    connected: Boolean(p.ws && p.ws.readyState === WebSocket.OPEN),
  }));
}

async function finishRoomMatch(code, room, winningTeam = null) {
  if (!room.match || room.match.finished) return;
  room.match.finished = true;

  const durationSec = Math.round((Date.now() - room.match.startedAt) / 1000);
  const participants = Array.from(room.players.values()).map((p) => ({
    id: p.id,
    name: p.name,
    team: p.team,
    gun: p.gun,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    shots: p.shots,
    hits: p.hits,
    won:
      room.match.gameMode === "team-battle"
        ? p.team === winningTeam
        : room.match.gameMode === "last-player-standing"
        ? room.match.winnerId
          ? p.id === room.match.winnerId
          : p.alive
        : p.score > 0 &&
          p.score ===
            Math.max(...Array.from(room.players.values()).map((x) => x.score)),
  }));
  for (const participant of participants)
    participant.losses = participant.won ? 0 : 1;

  broadcastToRoom(code, {
    type: "match_end",
    room: code,
    gameMode: room.match.gameMode,
    winningTeam,
    wavesCleared: room.match.wavesCleared,
    durationSec,
    roster: participants,
  });

  await db.recordMatchResult({
    roomCode: code,
    gameMode: room.match.gameMode,
    winningTeam,
    wavesCleared: room.match.wavesCleared,
    durationSec,
    players: participants,
  });
}

function removePlayerFromRoom(roomCode, clientId, reason = "left") {
  const room = rooms.get(roomCode);
  if (!room) return;
  const leavingPlayer = room.players.get(clientId);
  if (!leavingPlayer) return;
  if (leavingPlayer.reconnectTimer) clearTimeout(leavingPlayer.reconnectTimer);
  if (leavingPlayer.respawnTimer) clearTimeout(leavingPlayer.respawnTimer);

  for (const [targetId, cameraId] of room.activePairs || []) {
    if (targetId === clientId || cameraId === clientId) {
      const counterpartId = targetId === clientId ? cameraId : targetId;
      const counterpart = room.players.get(counterpartId);
      if (counterpart?.ws?.readyState === WebSocket.OPEN) {
        try {
          counterpart.ws.send(
            JSON.stringify({
              type: "pairing_revoked",
              reason: "paired player left the room",
            })
          );
        } catch {}
      }
      room.activePairs.delete(targetId);
    }
  }
  for (const [token, entry] of room.pairTokens || []) {
    if (entry.ownerId === clientId) room.pairTokens.delete(token);
  }
  room.players.delete(clientId);
  console.info(
    `[room] membership_removed room=${roomCode} session=${clientId} reason=${reason} remaining=${room.players.size}`
  );

  if (room.hostId === clientId) {
    const nextHost = Array.from(room.players.values()).find(
      (player) => player.ws?.readyState === WebSocket.OPEN
    );
    room.hostId = nextHost?.id || null;
  }
  if (room.players.size === 0) {
    rooms.delete(roomCode);
    return;
  }
  broadcastToRoom(roomCode, {
    type: "peer_left",
    id: clientId,
    name: leavingPlayer.name || "Ranger",
    hostId: room.hostId,
    playerCount: room.players.size,
    roster: serializeRoster(room),
  });
  broadcastToRoom(roomCode, {
    type: "ROOM_INFO",
    room: roomCode,
    hostId: room.hostId,
    count: room.players.size,
  });
  if (room.match?.gameMode === "last-player-standing") {
    const survivors = Array.from(room.players.values()).filter(
      (player) => player.alive
    );
    if (survivors.length <= 1)
      finishRoomMatch(roomCode, room, survivors[0]?.team || null);
  }
}

function leaveCurrentRoom(ws) {
  if (!ws.roomCode) return;
  const roomCode = ws.roomCode;
  removePlayerFromRoom(roomCode, ws.clientId, "intentional-rejoin");
  ws.roomCode = null;
}

function markSocketDisconnected(ws, code, reason) {
  const roomCode = ws.roomCode;
  const clientId = ws.clientId;
  const room = roomCode && rooms.get(roomCode);
  const player = room?.players.get(clientId);
  if (!player || player.ws !== ws) return; // stale socket from a replaced connection

  player.ws = null;
  player.disconnectedAt = Date.now();
  ws.roomCode = null;
  console.warn(
    `[ws] disconnected session=${clientId} room=${roomCode} code=${code} reason=${String(
      reason || ""
    ).slice(0, 120)} graceMs=${PLAYER_RECONNECT_GRACE_MS}`
  );

  if (room.hostId === clientId) {
    const nextHost = Array.from(room.players.values()).find(
      (candidate) => candidate.ws?.readyState === WebSocket.OPEN
    );
    room.hostId = nextHost?.id || null;
  }
  broadcastToRoom(roomCode, {
    type: "peer_disconnected",
    id: clientId,
    name: player.name,
    hostId: room.hostId,
    graceMs: PLAYER_RECONNECT_GRACE_MS,
    roster: serializeRoster(room),
  });

  if (player.reconnectTimer) clearTimeout(player.reconnectTimer);
  player.reconnectTimer = setTimeout(() => {
    const currentRoom = rooms.get(roomCode);
    const current = currentRoom?.players.get(clientId);
    if (
      !current ||
      current.ws ||
      current.disconnectedAt !== player.disconnectedAt
    )
      return;
    console.warn(
      `[ws] reconnect_grace_expired session=${clientId} room=${roomCode}`
    );
    removePlayerFromRoom(roomCode, clientId, "reconnect-grace-expired");
  }, PLAYER_RECONNECT_GRACE_MS);
  player.reconnectTimer.unref?.();
}

function createReconnectCredential() {
  return crypto.randomBytes(32).toString("base64url");
}
function hashReconnectCredential(token) {
  return crypto.createHash("sha256").update(String(token)).digest();
}
function validReconnectCredential(player, token) {
  if (typeof token !== "string" || token.length < 32 || token.length > 128)
    return false;
  const candidate = hashReconnectCredential(token);
  const matches = (stored) =>
    Boolean(
      stored &&
        candidate.length === stored.length &&
        crypto.timingSafeEqual(candidate, stored)
    );
  return (
    (Date.now() <= (player?.reconnectTokenExpiresAt || 0) &&
      matches(player?.reconnectTokenHash)) ||
    (Date.now() <= (player?.previousReconnectTokenUntil || 0) &&
      matches(player?.previousReconnectTokenHash))
  );
}

function buildSessionPayload(
  roomCode,
  room,
  player,
  reconnectToken,
  resumed = false
) {
  const peers = Array.from(room.players.values())
    .filter((entry) => entry.id !== player.id)
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      team: entry.team,
      mode: entry.mode,
      gun: entry.gun,
      hp: entry.hp,
      maxHp: entry.maxHp,
      shield: entry.shield,
      score: entry.score,
      kills: entry.kills,
      deaths: entry.deaths,
      yaw: entry.yaw,
      pitch: entry.pitch,
      color: entry.color,
      position: { x: entry.x, y: entry.y, z: entry.z },
      spawnYaw: entry.spawnYaw,
      aimYaw: entry.spawnYaw + entry.yaw,
      aimPitch: entry.pitch,
      alive: entry.alive,
      connected: Boolean(entry.ws && entry.ws.readyState === WebSocket.OPEN),
    }));
  return {
    type: "joined",
    resumed,
    id: player.id,
    room: roomCode,
    hostId: room.hostId,
    playerCount: room.players.size,
    reconnectToken,
    serverInstanceId: SERVER_INSTANCE_ID,
    player: {
      id: player.id,
      name: player.name,
      team: player.team,
      gun: player.gun,
      hp: player.hp,
      maxHp: player.maxHp,
      shield: player.shield,
      score: player.score,
      kills: player.kills,
      deaths: player.deaths,
      alive: player.alive,
      position: { x: player.x, y: player.y, z: player.z },
      spawnYaw: player.spawnYaw,
    },
    peers,
    roster: serializeRoster(room),
    match: room.match
      ? {
          gameMode: room.match.gameMode,
          startedAt: room.match.startedAt,
          durationSec: room.match.durationSec,
          wave: room.match.wave,
          wavesCleared: room.match.wavesCleared,
          teamScores: room.match.teamScores,
          aiTargets: room.match.aiTargets,
          finished: room.match.finished,
        }
      : null,
  };
}

wss.on("connection", (ws) => {
  ws.clientId = `lw_${nextId++}_${Math.random().toString(36).slice(2, 6)}`;
  ws.roomCode = null;
  ws.playerName = "Ranger";
  ws.messageWindowAt = Date.now();
  ws.messageCount = 0;
  ws.lastStateAt = 0;
  ws.pairClaimWindowAt = 0;
  ws.pairClaimCount = 0;
  ws.lastPongAt = Date.now();
  ws.on("pong", () => {
    ws.lastPongAt = Date.now();
    ws.isAlive = true;
  });
  console.info(
    `[ws] connected session=${ws.clientId} serverInstance=${SERVER_INSTANCE_ID}`
  );

  ws.on("message", async (raw) => {
    const nowForRateLimit = Date.now();
    if (nowForRateLimit - ws.messageWindowAt >= 1000) {
      ws.messageWindowAt = nowForRateLimit;
      ws.messageCount = 0;
    }
    ws.messageCount += 1;
    if (ws.messageCount > 150) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "latency_ping") {
      if (ws.readyState === WebSocket.OPEN)
        ws.send(
          JSON.stringify({
            type: "latency_pong",
            sentAt: Number(msg.sentAt) || 0,
          })
        );
      return;
    }

    if (msg.type === "resume") {
      const roomCode = sanitizeRoom(msg.room);
      const room = rooms.get(roomCode);
      const playerId = String(msg.id || "");
      const player = room?.players.get(playerId);
      const disconnectedWithinGrace =
        player &&
        !player.ws &&
        player.disconnectedAt &&
        Date.now() - player.disconnectedAt <= PLAYER_RECONNECT_GRACE_MS;
      const replacingLiveSocket = player?.ws && player.ws !== ws;
      if (
        !room ||
        !player ||
        (!disconnectedWithinGrace && !replacingLiveSocket) ||
        !validReconnectCredential(player, msg.token)
      ) {
        if (ws.readyState === WebSocket.OPEN)
          ws.send(
            JSON.stringify({
              type: "session_invalid",
              reason:
                "The previous match session is unavailable. The server may have restarted or the recovery window expired.",
              serverInstanceId: SERVER_INSTANCE_ID,
            })
          );
        console.warn(
          `[ws] resume_rejected session=${playerId || "unknown"} room=${
            roomCode || "unknown"
          }`
        );
        return;
      }
      if (player.ws === ws && ws.reconnectToken) {
        ws.send(
          JSON.stringify(
            buildSessionPayload(roomCode, room, player, ws.reconnectToken, true)
          )
        );
        return;
      }
      if (player.reconnectTimer) clearTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
      player.disconnectedAt = null;
      const previousHostId = room.hostId;
      const oldSocket = player.ws;
      if (
        oldSocket &&
        oldSocket !== ws &&
        oldSocket.readyState === WebSocket.OPEN
      ) {
        console.warn(
          `[ws] duplicate_connection_replaced session=${player.id} room=${roomCode}`
        );
      }
      player.ws = ws;
      ws.clientId = player.id;
      ws.playerName = player.name;
      ws.roomCode = roomCode;
      const nextToken = createReconnectCredential();
      player.previousReconnectTokenHash = player.reconnectTokenHash;
      player.previousReconnectTokenUntil = Date.now() + 45000;
      player.reconnectTokenHash = hashReconnectCredential(nextToken);
      player.reconnectTokenExpiresAt = Date.now() + RECONNECT_TOKEN_TTL_MS;
      ws.reconnectToken = nextToken;
      player.xrActive = Boolean(msg.xrActive);
      if (!room.hostId) room.hostId = player.id;
      if (
        oldSocket &&
        oldSocket !== ws &&
        oldSocket.readyState === WebSocket.OPEN
      ) {
        oldSocket.reconnectToken = null;
        oldSocket.close(4001, "Session resumed on another connection");
      }
      ws.send(
        JSON.stringify(
          buildSessionPayload(roomCode, room, player, nextToken, true)
        )
      );
      broadcastToRoom(
        roomCode,
        {
          type: "peer_reconnected",
          id: player.id,
          name: player.name,
          hostId: room.hostId,
          roster: serializeRoster(room),
        },
        player.id
      );
      console.info(
        `[ws] session_restored session=${
          player.id
        } room=${roomCode} hostChanged=${previousHostId !== room.hostId}`
      );
      return;
    }

    if (msg.type === "profile_request") {
      const name = sanitizeName(msg.name);
      try {
        const profile = await db.upsertPlayerProfile(
          name,
          sanitizeGun(msg.gun)
        );
        const leaderboard = await db.getLeaderboard(10);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({ type: "profile_data", profile, leaderboard })
          );
        }
      } catch (error) {
        console.error("[ws] profile request failed:", error.message);
        if (ws.readyState === WebSocket.OPEN)
          ws.send(
            JSON.stringify({
              type: "profile_data",
              profile: { name, persistent: false },
              leaderboard: [],
            })
          );
      }
      return;
    }

    if (msg.type === "pairing_create") {
      const room = ws.roomCode && rooms.get(ws.roomCode);
      if (!room || !room.players.has(ws.clientId)) {
        ws.send(
          JSON.stringify({
            type: "error",
            message: "Join a room before creating a pairing code.",
          })
        );
        return;
      }
      // One-time room-scoped consent code. It expires after 60 seconds and is
      // bound to the server-issued player session that generated it.
      for (const [code, entry] of room.pairTokens) {
        if (entry.ownerId === ws.clientId || entry.expiresAt <= Date.now())
          room.pairTokens.delete(code);
      }
      let token;
      do {
        token = String(crypto.randomInt(100000, 1000000));
      } while (room.pairTokens.has(token));
      room.pairTokens.set(token, {
        ownerId: ws.clientId,
        expiresAt: Date.now() + 60000,
      });
      ws.send(
        JSON.stringify({ type: "pairing_code", token, expiresInMs: 60000 })
      );
      return;
    }

    if (msg.type === "pairing_claim") {
      if (Date.now() - ws.pairClaimWindowAt >= 60000) {
        ws.pairClaimWindowAt = Date.now();
        ws.pairClaimCount = 0;
      }
      ws.pairClaimCount += 1;
      if (ws.pairClaimCount > 5) {
        ws.send(
          JSON.stringify({
            type: "error",
            message:
              "Too many pairing attempts. Wait one minute before trying again.",
          })
        );
        return;
      }
      const room = ws.roomCode && rooms.get(ws.roomCode);
      const token = String(msg.token || "");
      const entry = room?.pairTokens.get(token);
      if (
        !room ||
        !/^\d{6}$/.test(token) ||
        !entry ||
        entry.expiresAt <= Date.now()
      ) {
        room?.pairTokens.delete(token);
        ws.send(
          JSON.stringify({
            type: "error",
            message:
              "Pairing code is invalid or expired. Ask the player to generate a new code.",
          })
        );
        return;
      }
      if (entry.ownerId === ws.clientId) {
        ws.send(
          JSON.stringify({
            type: "error",
            message: "You cannot pair your own camera session.",
          })
        );
        return;
      }
      const target = room.players.get(entry.ownerId);
      if (!target || !target.ws || target.ws.readyState !== WebSocket.OPEN) {
        room.pairTokens.delete(token);
        ws.send(
          JSON.stringify({
            type: "error",
            message:
              "The player who generated this code is no longer in the room.",
          })
        );
        return;
      }
      room.pairTokens.delete(token);
      room.activePairs ||= new Map();
      // Enforce one camera association per player and one paired player per camera.
      for (const [existingTargetId, existingCameraId] of room.activePairs) {
        if (
          existingTargetId === target.id ||
          existingCameraId === ws.clientId
        ) {
          const oldCounterpartId =
            existingTargetId === target.id
              ? existingCameraId
              : existingTargetId;
          const oldCounterpart = room.players.get(oldCounterpartId);
          if (oldCounterpart?.ws?.readyState === WebSocket.OPEN) {
            oldCounterpart.ws.send(
              JSON.stringify({
                type: "pairing_revoked",
                reason: "replaced by a new pairing",
              })
            );
          }
          room.activePairs.delete(existingTargetId);
        }
      }
      room.activePairs.set(target.id, ws.clientId);
      ws.send(
        JSON.stringify({
          type: "pairing_verified",
          player: {
            id: target.id,
            name: target.name,
            team: target.team,
            hp: target.hp,
            maxHp: target.maxHp,
          },
        })
      );
      target.ws.send(
        JSON.stringify({ type: "pairing_claimed", by: ws.playerName })
      );
      return;
    }

    if (msg.type === "pairing_revoke") {
      const room = ws.roomCode && rooms.get(ws.roomCode);
      if (room) {
        for (const [code, entry] of room.pairTokens) {
          if (entry.ownerId === ws.clientId) room.pairTokens.delete(code);
        }
        for (const [targetId, cameraId] of room.activePairs || []) {
          if (targetId === ws.clientId || cameraId === ws.clientId) {
            const counterpartId =
              targetId === ws.clientId ? cameraId : targetId;
            const counterpart = room.players.get(counterpartId);
            if (counterpart?.ws?.readyState === WebSocket.OPEN) {
              counterpart.ws.send(
                JSON.stringify({
                  type: "pairing_revoked",
                  reason: "participant revoked pairing",
                })
              );
            }
            room.activePairs.delete(targetId);
          }
        }
      }
      ws.send(JSON.stringify({ type: "pairing_revoked" }));
      return;
    }

    if (msg.type === "join" || msg.type === "JOIN") {
      const code = sanitizeRoom(msg.room);
      if (!code || code.length < 3) {
        ws.send(
          JSON.stringify({
            type: "error",
            message: "Room code must be 3-6 characters.",
          })
        );
        return;
      }

      const pData =
        msg.player && typeof msg.player === "object" ? msg.player : msg;
      if ((pData.mode || msg.mode) !== "webxr-ar" || pData.xrActive !== true) {
        ws.send(
          JSON.stringify({
            type: "error",
            message:
              "Immersive AR is required to join gameplay. Camera/gyro fallback modes are disabled.",
          })
        );
        return;
      }

      const currentRoom = ws.roomCode && rooms.get(ws.roomCode);
      const currentPlayer = currentRoom?.players.get(ws.clientId);
      if (currentPlayer?.ws === ws && ws.roomCode === code) {
        console.warn(
          `[ws] duplicate_join_ignored session=${ws.clientId} room=${code}`
        );
        if (ws.reconnectToken)
          ws.send(
            JSON.stringify(
              buildSessionPayload(
                code,
                currentRoom,
                currentPlayer,
                ws.reconnectToken,
                false
              )
            )
          );
        return;
      }

      if (!rooms.has(code) && rooms.size >= MAX_ROOMS) {
        ws.send(
          JSON.stringify({
            type: "error",
            message: "Server room limit reached.",
          })
        );
        return;
      }

      leaveCurrentRoom(ws);

      if (!rooms.has(code)) {
        rooms.set(code, {
          hostId: ws.clientId,
          players: new Map(),
          pairTokens: new Map(),
          activePairs: new Map(),
          match: null,
        });
      }
      const room = rooms.get(code);

      if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
        ws.send(
          JSON.stringify({
            type: "error",
            message: `Room is full (max ${MAX_PLAYERS_PER_ROOM} players).`,
          })
        );
        return;
      }

      const requestedMode = pData.gameMode || msg.gameMode;
      const gameMode = sanitizeGameMode(requestedMode);
      const match = ensureRoomMatchState(room, code, gameMode);

      const requestedName = sanitizeName(pData.name || msg.name || "Ranger");
      const roomNames = new Set(
        Array.from(room.players.values(), (player) => player.name.toLowerCase())
      );
      let uniqueName = requestedName;
      let suffix = 2;
      while (roomNames.has(uniqueName.toLowerCase())) {
        const tail = String(suffix++);
        uniqueName = `${requestedName.slice(0, 18 - tail.length)}${tail}`;
      }
      ws.playerName = uniqueName;
      ws.roomCode = code;

      const occupiedSpawnSlots = new Set(
        Array.from(room.players.values(), (player) => player.spawnIndex)
      );
      let spawnIndex = 0;
      while (
        occupiedSpawnSlots.has(spawnIndex) &&
        spawnIndex < MAX_PLAYERS_PER_ROOM
      )
        spawnIndex += 1;
      const spawn = createSpawnPosition(spawnIndex, MAX_PLAYERS_PER_ROOM);
      const reconnectToken = createReconnectCredential();
      ws.reconnectToken = reconnectToken;
      const playerRecord = {
        spawnIndex,
        ws,
        reconnectTokenHash: hashReconnectCredential(reconnectToken),
        reconnectTokenExpiresAt: Date.now() + RECONNECT_TOKEN_TTL_MS,
        disconnectedAt: null,
        reconnectTimer: null,
        xrActive: Boolean(pData.xrActive),
        previousReconnectTokenHash: null,
        previousReconnectTokenUntil: 0,
        id: ws.clientId,
        name: ws.playerName,
        team: sanitizeTeam(pData.team, match.gameMode),
        mode: sanitizeTrackingMode(pData.mode),
        gun: sanitizeGun(pData.gun || msg.gun),
        hp: 100,
        maxHp: 100,
        shield: false,
        score: 0,
        kills: 0,
        deaths: 0,
        shots: 0,
        hits: 0,
        yaw: 0,
        pitch: 0,
        ...spawn,
        alive: true,
        respawnTimer: null,
        lastPositionAt: 0,
        color:
          typeof pData.color === "string"
            ? pData.color.slice(0, 12)
            : "#22d3ee",
        lastShotAt: 0,
      };
      room.players.set(ws.clientId, playerRecord);
      console.info(
        `[room] player_joined room=${code} session=${ws.clientId} name=${playerRecord.name} count=${room.players.size}`
      );

      ws.send(
        JSON.stringify(
          buildSessionPayload(code, room, playerRecord, reconnectToken, false)
        )
      );

      broadcastToRoom(
        code,
        {
          type: "peer_joined",
          id: ws.clientId,
          name: playerRecord.name,
          team: playerRecord.team,
          mode: playerRecord.mode,
          gun: playerRecord.gun,
          hp: playerRecord.hp,
          score: playerRecord.score,
          color: playerRecord.color,
          position: { x: playerRecord.x, y: playerRecord.y, z: playerRecord.z },
          spawnYaw: playerRecord.spawnYaw,
          aimYaw: playerRecord.spawnYaw + playerRecord.yaw,
          aimPitch: playerRecord.pitch,
          alive: playerRecord.alive,
          hostId: room.hostId,
          playerCount: room.players.size,
          roster: serializeRoster(room),
        },
        ws.clientId
      );

      broadcastToRoom(code, {
        type: "ROOM_INFO",
        room: code,
        hostId: room.hostId,
        count: room.players.size,
      });
      broadcastToRoom(
        code,
        {
          type: "PLAYER_POSITION",
          player: {
            id: playerRecord.id,
            position: {
              x: playerRecord.x,
              y: playerRecord.y,
              z: playerRecord.z,
            },
            spawnYaw: playerRecord.spawnYaw,
            alive: playerRecord.alive,
          },
        },
        ws.clientId
      );
      return;
    }

    const room = ws.roomCode && rooms.get(ws.roomCode);
    if (!room) return;
    const self = room.players.get(ws.clientId);
    if (!self || self.ws !== ws) return;

    if (msg.type === "xr_presence") {
      self.xrActive = Boolean(msg.active);
      return;
    }

    if (msg.type === "mode_select" && room.hostId === ws.clientId) {
      const nextMode = sanitizeGameMode(msg.gameMode);
      room.match = {
        gameMode: nextMode,
        startedAt: Date.now(),
        durationSec: MATCH_DURATION_SEC,
        teamScores: { ALPHA: 0, BRAVO: 0 },
        wave: 1,
        wavesCleared: 0,
        aiTargets:
          nextMode === "solo-training" || nextMode === "survival"
            ? createAiWave(1, nextMode === "solo-training" ? 3 : 4)
            : [],
        finished: false,
        nextAiAttackAt: Date.now() + 3500,
      };
      for (const p of room.players.values()) {
        if (p.respawnTimer) clearTimeout(p.respawnTimer);
        p.respawnTimer = null;
        p.alive = true;
        p.hp = p.maxHp;
        p.score = 0;
        p.kills = 0;
        p.deaths = 0;
        p.shots = 0;
        p.hits = 0;
        p.team = sanitizeTeam(p.team, nextMode);
      }
      broadcastToRoom(ws.roomCode, {
        type: "mode_state",
        gameMode: nextMode,
        wave: 1,
        wavesCleared: 0,
        teamScores: room.match.teamScores,
        aiTargets: room.match.aiTargets,
        roster: serializeRoster(room),
      });
      return;
    }

    if (
      msg.type === "state" ||
      msg.type === "STATE" ||
      msg.type === "aim" ||
      msg.type === "PLAYER_AIM"
    ) {
      if (!self.xrActive) return;
      const pData =
        msg.player && typeof msg.player === "object" ? msg.player : msg;
      const now = Date.now();
      if (now - ws.lastStateAt < 25) return;
      ws.lastStateAt = now;
      const yaw = Number(pData.yaw);
      const pitch = Number(pData.pitch);
      self.yaw = Number.isFinite(yaw)
        ? Math.max(-Math.PI * 2, Math.min(Math.PI * 2, yaw))
        : self.yaw;
      self.pitch = Number.isFinite(pitch)
        ? Math.max(-1.2, Math.min(1.2, pitch))
        : self.pitch;
      self.shield = Boolean(pData.shield) && self.alive;
      if (pData.mode && pData.mode !== "webxr-ar") return;
      self.mode = "webxr-ar";
      // Positions are server-assigned spawn slots. Clients cannot teleport themselves.
      self.aimYaw = self.spawnYaw + self.yaw;
      self.aimPitch = self.pitch;
      if (pData.gun || msg.gun) {
        self.gun = sanitizeGun(pData.gun || msg.gun);
      }

      const statePayload = {
        room: ws.roomCode,
        player: {
          id: ws.clientId,
          name: self.name,
          team: self.team,
          mode: self.mode,
          gun: self.gun,
          hp: self.hp,
          shield: self.shield,
          score: self.score,
          kills: self.kills,
          yaw: self.yaw,
          pitch: self.pitch,
          color: self.color,
          position: { x: self.x, y: self.y, z: self.z },
          spawnYaw: self.spawnYaw,
          aimYaw: self.aimYaw,
          aimPitch: self.aimPitch,
          alive: self.alive,
          lastSyncAt: now,
        },
      };
      broadcastToRoom(
        ws.roomCode,
        { type: "PLAYER_STATE", ...statePayload },
        ws.clientId
      );
      broadcastToRoom(
        ws.roomCode,
        { type: "STATE", ...statePayload },
        ws.clientId
      );
      return;
    }

    if (msg.type === "shoot" || msg.type === "hit") {
      if (!self.xrActive) return;
      const match = ensureRoomMatchState(room, ws.roomCode, "ffa");
      if (match.finished || !self.alive) return;

      const gun = sanitizeGun(msg.gun || self.gun);
      self.gun = gun;
      const spec = GUN_SPECS[gun];

      const now = Date.now();
      if (now - self.lastShotAt < spec.cooldownMs) return;
      self.lastShotAt = now;
      self.shots += 1;

      const requestedYaw = Number(msg.yaw);
      const requestedPitch = Number(msg.pitch);
      if (
        Number.isFinite(requestedYaw) &&
        Math.abs(angleDiff(requestedYaw, self.yaw)) > 0.35
      )
        return;
      if (
        Number.isFinite(requestedPitch) &&
        Math.abs(requestedPitch - self.pitch) > 0.35
      )
        return;
      const shotYaw = self.yaw;
      const shotPitch = self.pitch;

      broadcastToRoom(
        ws.roomCode,
        {
          type: "shot",
          shooterId: ws.clientId,
          shooterName: self.name,
          team: self.team,
          gun,
          yaw: shotYaw,
          pitch: shotPitch,
        },
        ws.clientId
      );

      if (typeof msg.targetId === "string" && msg.targetId.startsWith("ai_")) {
        const idx = match.aiTargets.findIndex((t) => t.id === msg.targetId);
        if (idx !== -1) {
          const ai = match.aiTargets[idx];
          const angularError = Math.hypot(
            angleDiff(ai.yaw, shotYaw),
            ai.pitch - shotPitch
          );
          if (angularError <= spec.hitRadius + 0.14) {
            ai.hp -= spec.damage;
            self.hits += 1;
            self.score += spec.scoreHit;
            let destroyed = false;
            if (ai.hp <= 0) {
              destroyed = true;
              self.kills += 1;
              self.score += 50;
              match.aiTargets.splice(idx, 1);
              if (match.aiTargets.length === 0) {
                match.wavesCleared += 1;
                match.wave += 1;
                match.aiTargets = createAiWave(
                  match.wave,
                  match.gameMode === "solo-training"
                    ? 3
                    : Math.min(6, 3 + match.wave)
                );
              }
            }
            const payload = {
              type: "ai_hit",
              shooterId: ws.clientId,
              targetId: ai.id,
              destroyed,
              score: self.score,
              kills: self.kills,
              wave: match.wave,
              wavesCleared: match.wavesCleared,
              aiTargets: match.aiTargets,
            };
            if (ws.readyState === WebSocket.OPEN)
              ws.send(JSON.stringify(payload));
            broadcastToRoom(ws.roomCode, payload, ws.clientId);
          }
        }
        return;
      }

      // Training and Survival are PvE modes; a missed/invalid AI shot must not
      // fall through into the player-versus-player hit resolver.
      if (match.gameMode === "solo-training" || match.gameMode === "survival")
        return;

      let verifiedTarget = null;
      let verifiedHit = null;
      let bestDistance = Infinity;
      const worldAim = getWorldAim(self);
      for (const [peerId, candidate] of room.players.entries()) {
        if (peerId === ws.clientId || !candidate.alive) continue;
        if (match.gameMode === "team-battle" && self.team === candidate.team)
          continue;
        const distance = Math.hypot(
          candidate.x - self.x,
          candidate.y - self.y,
          candidate.z - self.z
        );
        if (
          distance > spec.maxRange ||
          distance < 0.1 ||
          distance >= bestDistance
        )
          continue;
        const hit = intersectAimWithPlayer(self, candidate, worldAim);
        if (hit && hit.distance <= spec.maxRange) {
          bestDistance = hit.distance;
          verifiedTarget = candidate;
          verifiedHit = hit;
        }
      }
      if (!verifiedTarget) return;

      self.hits += 1;
      const damage = verifiedTarget.shield ? spec.shieldDamage : spec.damage;
      verifiedTarget.hp = Math.max(0, verifiedTarget.hp - damage);
      let eliminated = false;

      if (verifiedTarget.hp === 0) {
        eliminated = true;
        self.kills += 1;
        self.score += 100;
        verifiedTarget.deaths += 1;
        verifiedTarget.alive = false;
        verifiedTarget.shield = false;
        if (verifiedTarget.respawnTimer)
          clearTimeout(verifiedTarget.respawnTimer);

        if (match.gameMode === "team-battle") {
          match.teamScores[self.team] = (match.teamScores[self.team] || 0) + 1;
          if (match.teamScores[self.team] >= 15)
            finishRoomMatch(ws.roomCode, room, self.team);
        } else if (match.gameMode === "last-player-standing") {
          const survivors = Array.from(room.players.values()).filter(
            (p) => p.alive
          );
          if (survivors.length <= 1)
            finishRoomMatch(ws.roomCode, room, survivors[0]?.team || null);
        } else {
          const targetId = verifiedTarget.id;
          const targetRoomCode = ws.roomCode;
          verifiedTarget.respawnTimer = setTimeout(() => {
            const currentRoom = rooms.get(targetRoomCode);
            const current = currentRoom?.players.get(targetId);
            if (!current || currentRoom.match?.finished) return;
            current.hp = current.maxHp;
            current.alive = true;
            current.shield = false;
            current.respawnTimer = null;
            broadcastToRoom(targetRoomCode, {
              type: "PLAYER_RESPAWNED",
              player: {
                id: current.id,
                hp: current.hp,
                alive: true,
                position: { x: current.x, y: current.y, z: current.z },
              },
              roster: serializeRoster(currentRoom),
            });
          }, RESPAWN_DELAY_MS);
        }
      } else {
        self.score += spec.scoreHit;
      }

      broadcastToRoom(ws.roomCode, {
        type: "hit",
        shooterId: ws.clientId,
        shooterName: self.name,
        gun,
        targetId: verifiedTarget.id,
        targetName: verifiedTarget.name,
        hitPart: verifiedHit?.part || "body",
        hitDistance: Number((verifiedHit?.distance || 0).toFixed(2)),
        damage,
        hp: verifiedTarget.hp,
        shield: verifiedTarget.shield,
        score: self.score,
        kills: self.kills,
        eliminated,
        targetAlive: verifiedTarget.alive,
        respawnDelayMs:
          match.gameMode === "last-player-standing" ? 0 : RESPAWN_DELAY_MS,
        teamScores: match.teamScores,
      });
      if (eliminated)
        broadcastToRoom(ws.roomCode, {
          type: "PLAYER_ELIMINATED",
          playerId: verifiedTarget.id,
          by: self.id,
          byName: self.name,
          gameMode: match.gameMode,
        });
    }
  });

  ws.on("close", (code, reason) =>
    markSocketDisconnected(ws, code, reason?.toString())
  );
  ws.on("error", (error) =>
    console.warn(
      `[ws] socket_error session=${ws.clientId} room=${
        ws.roomCode || "none"
      }: ${error.message}`
    )
  );
});

const heartbeatTimer = setInterval(() => {
  const now = Date.now();
  for (const ws of wss.clients) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (now - (ws.lastPongAt || now) > WS_HEARTBEAT_TIMEOUT_MS) {
      console.warn(
        `[ws] heartbeat_timeout session=${ws.clientId} room=${
          ws.roomCode || "none"
        } silentMs=${now - (ws.lastPongAt || now)}`
      );
      ws.terminate();
      continue;
    }
    try {
      ws.ping();
    } catch (error) {
      console.warn(`[ws] ping_failed session=${ws.clientId}: ${error.message}`);
    }
  }
}, WS_HEARTBEAT_INTERVAL_MS);
heartbeatTimer.unref?.();
wss.on("close", () => clearInterval(heartbeatTimer));

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (!room.match || room.match.finished || room.players.size === 0) continue;
    if (room.match.gameMode === "solo-training") continue;
    if (room.match.gameMode === "survival") {
      if (now >= (room.match.nextAiAttackAt || 0)) {
        const candidates = Array.from(room.players.values());
        if (candidates.length) {
          const target =
            candidates[Math.floor(Math.random() * candidates.length)];
          const damage = Math.min(24, 6 + room.match.wave * 2);
          target.hp = Math.max(
            0,
            target.hp - (target.shield ? Math.ceil(damage * 0.35) : damage)
          );
          let eliminated = false;
          if (target.hp === 0) {
            eliminated = true;
            target.deaths += 1;
            target.hp = target.maxHp;
            target.shield = false;
          }
          broadcastToRoom(code, {
            type: "survival_hit",
            targetId: target.id,
            targetName: target.name,
            damage,
            hp: target.hp,
            eliminated,
            wave: room.match.wave,
          });
        }
        room.match.nextAiAttackAt =
          now + Math.max(1800, 5200 - room.match.wave * 180);
      }
      continue;
    }
    const elapsedSec = (now - room.match.startedAt) / 1000;
    if (elapsedSec >= room.match.durationSec) {
      if (room.match.gameMode === "last-player-standing") {
        const candidates = Array.from(room.players.values()).filter(
          (player) => player.alive
        );
        candidates.sort((a, b) => b.score - a.score || b.kills - a.kills);
        room.match.winnerId = candidates[0]?.id || null;
        finishRoomMatch(code, room, null);
        continue;
      }
      const winner =
        room.match.teamScores.ALPHA === room.match.teamScores.BRAVO
          ? null
          : room.match.teamScores.ALPHA > room.match.teamScores.BRAVO
          ? "ALPHA"
          : "BRAVO";
      finishRoomMatch(code, room, winner);
    }
  }
}, 5000);

db.initDb()
  .catch((error) => {
    console.error(
      "[startup] Continuing without persistent storage:",
      error.message
    );
  })
  .finally(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(
        `Light Wars AR multiplayer server listening on 0.0.0.0:${PORT} instance=${SERVER_INSTANCE_ID}`
      );
      console.log(
        `[ws] heartbeat=${WS_HEARTBEAT_INTERVAL_MS}ms timeout=${WS_HEARTBEAT_TIMEOUT_MS}ms reconnectGrace=${PLAYER_RECONNECT_GRACE_MS}ms`
      );
    });
  });
