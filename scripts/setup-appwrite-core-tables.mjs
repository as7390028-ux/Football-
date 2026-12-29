const endpoint = (process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/$/, "");
const projectId = process.env.APPWRITE_PROJECT_ID || "6b320dfa00059300888a";
const databaseId = process.env.APPWRITE_DATABASE_ID || "6b320eaf0007e1c5e91a";
const apiKey = process.env.APPWRITE_API_KEY;

if (!apiKey) throw new Error("Missing APPWRITE_API_KEY GitHub Actions secret.");

const headers = {
  "Content-Type": "application/json",
  "X-Appwrite-Project": projectId,
  "X-Appwrite-Key": apiKey,
  "X-Appwrite-Response-Format": "2.8.0",
};

async function request(path, options = {}) {
  const response = await fetch(`${endpoint}${path}`, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.message || `Appwrite HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return body;
}

const db = encodeURIComponent(databaseId);
const tables = {
  teams: {
    name: "Teams",
    columns: [
      ["provider_id", "varchar", 64, true],
      ["name", "varchar", 120, true],
      ["short_name", "varchar", 40, false],
      ["image_url", "varchar", 512, false],
      ["competition_id", "varchar", 64, true],
      ["season", "varchar", 16, true],
    ],
  },
  matches: {
    name: "Matches",
    columns: [
      ["provider_id", "varchar", 64, true],
      ["competition_id", "varchar", 64, true],
      ["season", "varchar", 16, true],
      ["home_team_id", "varchar", 64, true],
      ["away_team_id", "varchar", 64, true],
      ["kickoff_at", "datetime", null, true],
      ["status", "varchar", 32, true],
      ["home_score", "integer", null, false],
      ["away_score", "integer", null, false],
      ["updated_at", "datetime", null, false],
    ],
  },
  team_match_stats: {
    name: "Team Match Stats",
    columns: [
      ["match_id", "varchar", 64, true],
      ["team_id", "varchar", 64, true],
      ["venue", "varchar", 8, true],
      ["goals_for", "integer", null, false],
      ["goals_against", "integer", null, false],
      ["xg", "float", null, false],
      ["xga", "float", null, false],
      ["shots", "integer", null, false],
      ["shots_on_target", "integer", null, false],
      ["possession", "float", null, false],
      ["updated_at", "datetime", null, false],
    ],
  },
  standings: {
    name: "Standings",
    columns: [
      ["competition_id", "varchar", 64, true],
      ["team_id", "varchar", 64, true],
      ["played", "integer", null, false],
      ["won", "integer", null, false],
      ["drawn", "integer", null, false],
      ["lost", "integer", null, false],
      ["goals_for", "integer", null, false],
      ["goals_against", "integer", null, false],
      ["goal_difference", "integer", null, false],
      ["points", "integer", null, false],
      ["updated_at", "datetime", null, false],
    ],
  },
  team_season_stats: {
    name: "Team Season Stats",
    columns: [
      ["competition_id", "varchar", 64, true],
      ["team_id", "varchar", 64, true],
      ["season", "varchar", 16, true],
      ["home_played", "integer", null, false],
      ["home_goals_for", "integer", null, false],
      ["home_goals_against", "integer", null, false],
      ["away_played", "integer", null, false],
      ["away_goals_for", "integer", null, false],
      ["away_goals_against", "integer", null, false],
      ["home_xg", "float", null, false],
      ["away_xg", "float", null, false],
      ["home_xga", "float", null, false],
      ["away_xga", "float", null, false],
      ["updated_at", "datetime", null, false],
    ],
  },
  model_runs: {
    name: "Model Runs",
    columns: [
      ["match_id", "varchar", 64, true],
      ["model", "varchar", 40, true],
      ["home_lambda", "float", null, true],
      ["away_lambda", "float", null, true],
      ["rho", "float", null, false],
      ["probabilities_json", "varchar", 12000, true],
      ["model_version", "varchar", 40, true],
      ["created_at", "datetime", null, true],
    ],
  },
  sync_runs: {
    name: "Sync Runs",
    columns: [
      ["provider", "varchar", 40, true],
      ["started_at", "datetime", null, true],
      ["finished_at", "datetime", null, false],
      ["status", "varchar", 24, true],
      ["records_read", "integer", null, false],
      ["records_written", "integer", null, false],
      ["error_summary", "varchar", 2000, false],
    ],
  },
};

async function ensureTable(tableId, definition) {
  const tablePath = `/tablesdb/${db}/tables/${tableId}`;
  let exists = true;
  try {
    await request(tablePath);
    console.log(`Table ${tableId} already exists.`);
  } catch (error) {
    if (error.status !== 404) throw error;
    exists = false;
  }

  if (!exists) {
    await request(`/tablesdb/${db}/tables`, {
      method: "POST",
      body: JSON.stringify({
        tableId,
        name: definition.name,
        permissions: [],
        rowSecurity: false,
      }),
    });
    console.log(`Created table ${tableId}.`);
  }

  const current = await request(`${tablePath}/columns`);
  const existing = new Set((current.columns || []).map((column) => column.key));

  for (const [key, type, size, required] of definition.columns) {
    if (existing.has(key)) {
      console.log(`  ${tableId}.${key} exists; skipping.`);
      continue;
    }
    const payload = { key, required };
    if (size !== null) payload.size = size;
    await request(`${tablePath}/columns/${type}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    console.log(`  Created ${tableId}.${key} (${type}).`);
  }
}

async function main() {
  for (const [tableId, definition] of Object.entries(tables)) {
    await ensureTable(tableId, definition);
  }
  console.log("Core schema setup complete. No data rows were read or changed.");
}

main().catch((error) => {
  console.error(error.message);
  if (error.status) console.error(`HTTP status: ${error.status}`);
  process.exitCode = 1;
});
