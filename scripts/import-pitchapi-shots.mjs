import pg from "pg";

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 2
});
const KEY = process.env.PITCHAPI_API_KEY;
const BASE = "https://api.pitchapi.dev/v1";
const PAUSE_MS = 125;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let apiRequests = 0;

if (!KEY) throw new Error("Missing PITCHAPI_API_KEY secret");

async function api(path) {
  for (let attempt = 0; attempt < 5; attempt++) {
    let response;
    try {
      response = await fetch(BASE + path, { headers: { "X-API-KEY": KEY } });
    } catch (error) {
      if (attempt === 4) throw error;
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    const payload = await response.json().catch(() => ({}));
    if (response.ok) {
      apiRequests++;
      const quota = response.headers.get("x-quota-remaining");
      if (quota !== null && Number.isFinite(Number(quota)) && Number(quota) < 250) {
        throw new Error("PitchAPI safety stop: fewer than 250 requests remain");
      }
      return payload;
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      const retry = Number(response.headers.get("retry-after") || 0) * 1000;
      await sleep(Math.max(retry, 1000 * 2 ** attempt));
      continue;
    }
    throw new Error("PitchAPI " + response.status + ": " + (payload?.message || path));
  }
  throw new Error("PitchAPI retry limit reached");
}

function flattenShots(payload) {
  const data = payload?.data ?? payload;
  const periods = Array.isArray(data?.periods) ? data.periods : [];
  const shots = [];
  for (const period of periods) {
    for (const shot of (Array.isArray(period?.shots) ? period.shots : [])) {
      if (!shot?.id) continue;
      shots.push({ ...shot, period: period.period ?? null });
    }
  }
  // Some API responses may also expose a chronological top-level list.
  if (!shots.length && Array.isArray(data?.shots)) {
    for (const shot of data.shots) if (shot?.id) shots.push(shot);
  }
  return shots;
}

function shotRow(match, shot) {
  return {
    provider_id: String(shot.id),
    match_id: String(match.provider_id),
    competition_id: String(match.competition_id),
    season: match.season,
    team_id: shot.team_id == null ? null : String(shot.team_id),
    player_id: shot.player?.id == null ? null : String(shot.player.id),
    player_name: shot.player?.name ?? null,
    minute: shot.minute ?? null,
    added_time: shot.added_time ?? null,
    period: shot.period ?? null,
    event_type: shot.event_type ?? null,
    situation: shot.situation ?? null,
    shot_type: shot.shot_type ?? null,
    body_part: shot.body_part ?? null,
    expected_goals: shot.expected_goals ?? null,
    expected_goals_on_target: shot.expected_goals_on_target ?? null,
    x: shot.x ?? null,
    y: shot.y ?? null,
    goal_crossed_y: shot.goal_crossed_y ?? null,
    goal_crossed_z: shot.goal_crossed_z ?? null,
    blocked_x: shot.blocked_x ?? null,
    blocked_y: shot.blocked_y ?? null,
    is_inside_box: shot.is_inside_box ?? null,
    is_on_target: shot.is_on_target ?? null,
    is_blocked: shot.is_blocked ?? null,
    is_own_goal: shot.is_own_goal ?? null,
    is_saved_off_line: shot.is_saved_off_line ?? null,
    keeper_id: shot.keeper?.id ?? null,
    keeper_name: shot.keeper?.name ?? null,
    raw: shot
  };
}

async function main() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shots (
      id text PRIMARY KEY,
      row_data jsonb NOT NULL,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS shot_import_checkpoints (
      match_id text PRIMARY KEY,
      competition_id text NOT NULL,
      season text,
      shots_count integer NOT NULL DEFAULT 0,
      status text NOT NULL,
      imported_at timestamptz DEFAULT now(),
      error_summary text
    );
  `);

  const matches = await pool.query(`
    SELECT row_data
    FROM matches
    WHERE row_data->>'status' IN ('finished','fulltime','after extra time','after penalties')
       OR (row_data->>'home_score' ~ '^[0-9]+$' AND row_data->>'away_score' ~ '^[0-9]+$')
    ORDER BY row_data->>'kickoff_at', id
  `);
  const checkpoints = new Set((await pool.query(
    "SELECT match_id FROM shot_import_checkpoints WHERE status='complete'"
  )).rows.map(row => String(row.match_id)));

  const queue = matches.rows
    .map(row => row.row_data)
    .filter(match => match.provider_id && !checkpoints.has(String(match.provider_id)));

  console.log(JSON.stringify({
    completed_matches_found: matches.rowCount,
    already_complete: checkpoints.size,
    queued: queue.length
  }));

  let importedMatches = 0;
  let importedShots = 0;
  let emptyMatches = 0;
  let failures = 0;

  for (const match of queue) {
    const matchId = String(match.provider_id);
    try {
      await sleep(PAUSE_MS);
      const payload = await api("/matches/" + encodeURIComponent(matchId) + "/shots");
      const shots = flattenShots(payload);
      if (!Array.isArray(payload?.data?.periods) && !Array.isArray(payload?.periods) &&
          !Array.isArray(payload?.data?.shots) && !Array.isArray(payload?.shots)) {
        throw new Error("Unexpected shots response shape");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const shot of shots) {
          const row = shotRow(match, shot);
          const id = matchId + "_" + String(shot.id);
          await client.query(
            `INSERT INTO shots(id,row_data,updated_at)
             VALUES($1,$2,now())
             ON CONFLICT(id) DO UPDATE
             SET row_data=EXCLUDED.row_data,updated_at=now()`,
            [id, row]
          );
        }
        await client.query(
          `INSERT INTO shot_import_checkpoints(match_id,competition_id,season,shots_count,status,imported_at,error_summary)
           VALUES($1,$2,$3,$4,'complete',now(),NULL)
           ON CONFLICT(match_id) DO UPDATE SET
             competition_id=EXCLUDED.competition_id,
             season=EXCLUDED.season,
             shots_count=EXCLUDED.shots_count,
             status='complete',
             imported_at=now(),
             error_summary=NULL`,
          [matchId, String(match.competition_id), match.season ?? null, shots.length]
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      importedMatches++;
      importedShots += shots.length;
      if (!shots.length) emptyMatches++;
      console.log("Imported " + matchId + ": " + shots.length + " shots");
    } catch (error) {
      failures++;
      await pool.query(
        `INSERT INTO shot_import_checkpoints(match_id,competition_id,season,shots_count,status,imported_at,error_summary)
         VALUES($1,$2,$3,0,'failed',now(),$4)
         ON CONFLICT(match_id) DO UPDATE SET
           status='failed',imported_at=now(),error_summary=EXCLUDED.error_summary`,
        [matchId, String(match.competition_id), match.season ?? null, String(error.message).slice(0, 500)]
      );
      console.error("Failed " + matchId + ": " + error.message);
      if (String(error.message).includes("safety stop")) throw error;
    }
  }

  console.log(JSON.stringify({
    status: failures ? "partial" : "success",
    matches_found: matches.rowCount,
    queued: queue.length,
    imported_matches: importedMatches,
    imported_shots: importedShots,
    empty_matches: emptyMatches,
    failures,
    api_requests: apiRequests
  }));
  if (failures) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => pool.end());
