const { Pool } = require("pg");
const fs = require("fs");
const path = require("path");

const connectionString = process.env.DATABASE_URL;
const sslRequired =
  process.env.PGSSLMODE === "require" ||
  /railway/i.test(connectionString || "");
const pool = connectionString
  ? new Pool({
      connectionString,
      ssl: sslRequired
        ? {
            rejectUnauthorized:
              process.env.PGSSL_REJECT_UNAUTHORIZED === "true",
          }
        : undefined,
      max: Number(process.env.PG_POOL_MAX) || 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 8000,
    })
  : null;

let dbReady = false;
function isDbEnabled() {
  return Boolean(pool && dbReady);
}

async function initDb() {
  if (!pool) {
    console.warn(
      "[db] DATABASE_URL is not configured; persistence is disabled."
    );
    return false;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const migrations = [
      ["001_initial", "001_initial.sql"],
      ["002_pvp_stats", "002_pvp_stats.sql"],
    ];
    for (const [version, filename] of migrations) {
      const migrationPath = path.join(__dirname, "migrations", filename);
      if (!fs.existsSync(migrationPath)) {
        if (version === "001_initial")
          throw new Error(`Required migration missing: ${migrationPath}`);
        continue;
      }
      const applied = await client.query(
        "SELECT 1 FROM schema_migrations WHERE version = $1",
        [version]
      );
      if (applied.rowCount === 0) {
        await client.query(fs.readFileSync(migrationPath, "utf8"));
        await client.query(
          "INSERT INTO schema_migrations(version) VALUES ($1) ON CONFLICT DO NOTHING",
          [version]
        );
      }
    }
    await client.query("COMMIT");
    dbReady = true;
    console.log("[db] PostgreSQL schema is ready.");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    dbReady = false;
    console.error("[db] PostgreSQL initialization failed:", error.message);
    throw error;
  } finally {
    client.release();
  }
}

async function upsertPlayerProfile(name, gun) {
  if (!isDbEnabled()) return { name, preferredGun: gun, persistent: false };
  const { rows } = await pool.query(
    `INSERT INTO players(display_name, preferred_gun) VALUES($1,$2)
     ON CONFLICT(display_name) DO UPDATE SET preferred_gun=EXCLUDED.preferred_gun, updated_at=NOW()
     RETURNING id, display_name AS name, preferred_gun AS "preferredGun", matches_played AS "matchesPlayed", wins, losses, kills, deaths`,
    [name, gun]
  );
  return { ...rows[0], persistent: true };
}

async function getLeaderboard(limit = 10) {
  if (!isDbEnabled()) return [];
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
  const { rows } = await pool.query(
    `SELECT display_name AS name, matches_played AS "matchesPlayed", wins, losses, kills, deaths,
            CASE WHEN matches_played > 0 THEN ROUND((wins::numeric / matches_played) * 100, 1) ELSE 0 END AS "winRate"
     FROM players ORDER BY wins DESC, kills DESC, matches_played DESC LIMIT $1`,
    [safeLimit]
  );
  return rows;
}

async function recordMatchResult(match) {
  if (!isDbEnabled()) return false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `INSERT INTO matches(room_code, game_mode, winning_team, waves_cleared, duration_seconds)
       VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [
        match.roomCode,
        match.gameMode,
        match.winningTeam,
        match.wavesCleared || 0,
        match.durationSec || 0,
      ]
    );
    const matchId = result.rows[0].id;
    for (const p of match.players || []) {
      const profile = await client.query(
        `INSERT INTO players(display_name, preferred_gun, matches_played, wins, losses, kills, deaths)
         VALUES($1,$2,1,$3,$4,$5,$6)
         ON CONFLICT(display_name) DO UPDATE SET
           preferred_gun=EXCLUDED.preferred_gun,
           matches_played=players.matches_played+1,
           wins=players.wins+EXCLUDED.wins,
           losses=players.losses+EXCLUDED.losses,
           kills=players.kills+EXCLUDED.kills,
           deaths=players.deaths+EXCLUDED.deaths,
           updated_at=NOW()
         RETURNING id`,
        [
          p.name,
          p.gun || "rifle",
          p.won ? 1 : 0,
          p.won ? 0 : p.losses ?? 1,
          p.kills || 0,
          p.deaths || 0,
        ]
      );
      await client.query(
        `INSERT INTO match_players(match_id, player_id, team, score, kills, deaths, shots, hits, won)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          matchId,
          profile.rows[0].id,
          p.team,
          p.score || 0,
          p.kills || 0,
          p.deaths || 0,
          p.shots || 0,
          p.hits || 0,
          Boolean(p.won),
        ]
      );
    }
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[db] Could not persist match:", error.message);
    return false;
  } finally {
    client.release();
  }
}

module.exports = {
  initDb,
  isDbEnabled,
  upsertPlayerProfile,
  getLeaderboard,
  recordMatchResult,
};
