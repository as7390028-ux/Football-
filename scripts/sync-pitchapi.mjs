const APPWRITE_ENDPOINT = (process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/$/, "");
const APPWRITE_PROJECT_ID = process.env.APPWRITE_PROJECT_ID || "6b320dfa00059300888a";
const APPWRITE_DATABASE_ID = process.env.APPWRITE_DATABASE_ID || "6b320eaf0007e1c5e91a";
const APPWRITE_API_KEY = process.env.APPWRITE_API_KEY;
const PITCHAPI_API_KEY = process.env.PITCHAPI_API_KEY;
const SEASON_TARGET = process.env.FOOTBALL_SEASON || "2026/2027";
const PITCHAPI_BASE = "https://api.pitchapi.dev/v1";

if (!APPWRITE_API_KEY) throw new Error("Missing APPWRITE_API_KEY secret.");
if (!PITCHAPI_API_KEY) throw new Error("Missing PITCHAPI_API_KEY secret.");

const appwriteHeaders = {
  "Content-Type": "application/json",
  "X-Appwrite-Project": APPWRITE_PROJECT_ID,
  "X-Appwrite-Key": APPWRITE_API_KEY,
  "X-Appwrite-Response-Format": "2.8.0",
};
const pitchHeaders = { "X-API-KEY": PITCHAPI_API_KEY };

const targets = [
  { key: "premier-league", names: ["Premier League"], countries: ["GB", "ENG", "UK"] },
  { key: "la-liga", names: ["LaLiga", "La Liga"], countries: ["ES", "ESP"] },
  { key: "bundesliga", names: ["Bundesliga"], countries: ["DE", "DEU", "GER"] },
  { key: "serie-a", names: ["Serie A"], countries: ["IT", "ITA"] },
  { key: "ligue-1", names: ["Ligue 1"], countries: ["FR", "FRA"] },
  { key: "champions-league", names: ["UEFA Champions League", "Champions League"], countries: ["UEFA", "EU"] },
  { key: "europa-league", names: ["UEFA Europa League", "Europa League"], countries: ["UEFA", "EU"] },
  { key: "conference-league", names: ["UEFA Conference League", "Conference League"], countries: ["UEFA", "EU"] },
  { key: "super-lig", names: ["Süper Lig", "Super Lig", "Turkish Süper Lig"], countries: ["TR", "TUR"] },
  { key: "eredivisie", names: ["Eredivisie"], countries: ["NL", "NED", "NLD"] },
  { key: "saudi-pro-league", names: ["Saudi Pro League", "Saudi Professional League"], countries: ["SA", "KSA", "SAU"] },
];

const competitionKey = process.env.COMPETITION_KEY;
const selectedTargets = competitionKey ? targets.filter((target) => target.key === competitionKey) : targets;
if (competitionKey && selectedTargets.length !== 1) {
  throw new Error(`Unknown COMPETITION_KEY: ${competitionKey}`);
}

const db = encodeURIComponent(APPWRITE_DATABASE_ID);
const tablePath = (table) => `/tablesdb/${db}/tables/${table}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(url, headers, options = {}, label = "request") {
  let attempt = 0;
  while (true) {
    const response = await fetch(url, { ...options, headers: { ...headers, ...(options.headers || {}) } });
    const payload = await response.json().catch(() => ({}));
    if (response.ok) return payload;
    if ((response.status === 429 || response.status >= 500) && attempt < 5) {
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await sleep(Math.max(retryAfter * 1000, 1000 * (2 ** attempt)));
      attempt += 1;
      continue;
    }
    const message = payload?.error?.message || payload?.message || `${label} failed: HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.code = payload?.error?.code;
    throw error;
  }
}

async function pitch(path) {
  return request(`${PITCHAPI_BASE}${path}`, pitchHeaders, {}, "PitchAPI");
}

async function upsert(table, rowId, data) {
  const path = `${tablePath(table)}/rows/${encodeURIComponent(rowId)}`;
  try {
    await request(`${APPWRITE_ENDPOINT}${tablePath(table)}/rows`, appwriteHeaders, {
      method: "POST",
      body: JSON.stringify({ rowId, data, permissions: [] }),
    }, `Create ${table}/${rowId}`);
    return "created";
  } catch (error) {
    if (error.status !== 409) throw error;
  }
  await request(`${APPWRITE_ENDPOINT}${path}`, appwriteHeaders, {
    method: "PUT",
    body: JSON.stringify({ data }),
  }, `Update ${table}/${rowId}`);
  return "updated";
}

function normalized(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function selectSeason(league) {
  const seasons = league.seasons || [];
  const target = seasons.find((s) => s === SEASON_TARGET);
  if (target) return target;
  const calendar = SEASON_TARGET.slice(0, 4);
  if (seasons.includes(calendar)) return calendar;
  const close = seasons.find((s) => normalized(s).replace(/ /g, "") === normalized(SEASON_TARGET).replace(/ /g, ""));
  return close || null;
}

function pickLeague(catalogue, target) {
  const names = new Set(target.names.map(normalized));
  const countryMatches = catalogue.filter((league) => names.has(normalized(league.name)));
  const countrySpecific = countryMatches.filter((league) => target.countries.includes(String(league.country_code || "").toUpperCase()));
  const candidates = countrySpecific.length ? countrySpecific : countryMatches;
  if (candidates.length !== 1) {
    console.warn(`Skipping ${target.key}: expected one exact catalogue match, found ${candidates.length}.`);
    return null;
  }
  return candidates[0];
}

function teamRowId(leagueId, teamId) {
  return `${leagueId}_${teamId}`;
}

function toIso(value, fallbackDate) {
  if (value) return new Date(value).toISOString();
  if (fallbackDate) return new Date(`${fallbackDate}T00:00:00.000Z`).toISOString();
  return null;
}

function numeric(value) {
  return Number.isInteger(value) ? value : null;
}

function fixtureKey(match, ignoreKickoffDate = false) {
  const normalizeTeamId = (value) => String(value || "").replace(/^[^_]+_/, "");
  const home = normalizeTeamId(match.home_team?.id || match.home_team_id);
  const away = normalizeTeamId(match.away_team?.id || match.away_team_id);
  if (!home || !away) return null;

  // In these 18-team double round-robin leagues, each ordered home/away
  // pairing occurs once per season. Ignore kickoff date so postponements
  // and rescheduled dates still resolve to the same fixture.
  if (ignoreKickoffDate) return `${home}|${away}`;

  const kickoff = match.time_utc || match.kickoff_at || match.date;
  if (!kickoff) return null;
  const timestamp = new Date(kickoff).getTime();
  if (!Number.isFinite(timestamp)) return null;
  return `${home}|${away}|${new Date(timestamp).toISOString().slice(0, 10)}`;
}

function matchQuality(match) {
  const scored = Number.isInteger(match.score_home ?? match.home_score) && Number.isInteger(match.score_away ?? match.away_score);
  const status = normalized(match.status);
  const finished = /finished|complete|full time|ft/.test(status);
  return (scored ? 4 : 0) + (finished ? 2 : 0) + (match.time_utc || match.kickoff_at ? 1 : 0);
}

function kickoffTimestamp(match) {
  const value = match.time_utc || match.kickoff_at || match.date;
  const timestamp = value ? new Date(value).getTime() : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function deduplicateMatches(input, label, ignoreKickoffDate = false) {
  const chosen = new Map();
  let duplicates = 0;
  for (const match of input) {
    const key = fixtureKey(match, ignoreKickoffDate);
    if (!key) continue;
    const previous = chosen.get(key);
    if (!previous) chosen.set(key, match);
    else {
      duplicates += 1;
      const qualityDifference = matchQuality(match) - matchQuality(previous);
      if (qualityDifference > 0 || (qualityDifference === 0 && kickoffTimestamp(match) > kickoffTimestamp(previous))) {
        chosen.set(key, match);
      }
    }
  }
  console.log(`${label}: ${duplicates} duplicate fixture records removed; ${chosen.size} unique fixtures retained.`);
  return [...chosen.values()];
}

async function removeStoredDuplicates(competitionId, season) {
  const query = (attribute, value) => JSON.stringify({ method: "equal", attribute, values: [value] });
  const stored = [];
  let offset = 0;
  while (true) {
    const url = new URL(`${APPWRITE_ENDPOINT}${tablePath("matches")}/rows`);
    // Appwrite may return a smaller page than requested. Use its
    // documented 25-row page size and advance by the actual batch length.
    url.searchParams.set("limit", "25");
    url.searchParams.set("offset", String(offset));
    url.searchParams.append("queries[]", query("competition_id", competitionId));
    url.searchParams.append("queries[]", query("season", season));
    const page = await request(url.toString(), appwriteHeaders, {}, "List stored matches for duplicate cleanup");
    const batch = page.rows || [];
    stored.push(...batch);
    if (batch.length < 25 || stored.length >= Number(page.total || 0)) break;
    offset += batch.length;
  }

  // A club can play at most one match in a competition on a calendar day.
  // Resolve duplicate pairings and same-team/same-day conflicts together.
  const sorted = [...stored].sort((a, b) =>
    matchQuality(b) - matchQuality(a) || kickoffTimestamp(a) - kickoffTimestamp(b)
  );
  const kept = [];
  const usedTeamDays = new Set();
  const usedPairDays = new Set();
  const rejected = [];
  for (const row of sorted) {
    const home = String(row.home_team_id || "").replace(/^[^_]+_/, "");
    const away = String(row.away_team_id || "").replace(/^[^_]+_/, "");
    const kickoff = row.kickoff_at || row.time_utc || row.date;
    const timestamp = kickoff ? new Date(kickoff).getTime() : NaN;
    if (!home || !away || !Number.isFinite(timestamp)) {
      kept.push(row);
      continue;
    }
    const day = new Date(timestamp).toISOString().slice(0, 10);
    const pairDay = `${home}|${away}|${day}`;
    const homeDay = `${home}|${day}`;
    const awayDay = `${away}|${day}`;
    if (usedPairDays.has(pairDay) || usedTeamDays.has(homeDay) || usedTeamDays.has(awayDay)) {
      rejected.push(row);
      continue;
    }
    kept.push(row);
    usedPairDays.add(pairDay);
    usedTeamDays.add(homeDay);
    usedTeamDays.add(awayDay);
  }

  let deleted = 0;
  let alreadyMissing = 0;
  for (const duplicate of rejected) {
    try {
      await request(
        `${APPWRITE_ENDPOINT}${tablePath("matches")}/rows/${encodeURIComponent(duplicate.$id)}`,
        appwriteHeaders,
        { method: "DELETE" },
        "Delete duplicate or same-team same-day match"
      );
      deleted += 1;
    } catch (error) {
      // Another cleanup pass or concurrent sync may already have removed it.
      if (error.status === 404) {
        alreadyMissing += 1;
        continue;
      }
      throw error;
    }
  }
  console.log(`${competitionId}: deleted ${deleted} duplicate/conflicting rows; ${alreadyMissing} were already missing; ${kept.length} retained.`);
}
async function setPublicRead(table) {
  await request(`${APPWRITE_ENDPOINT}${tablePath(table)}`, appwriteHeaders, {
    method: "PUT",
    body: JSON.stringify({ name: table, permissions: ['read("any")'], rowSecurity: false }),
  }, `Set public read permission for ${table}`);
}

async function main() {
  console.log(`Starting PitchAPI sync for season ${SEASON_TARGET}${competitionKey ? `, competition ${competitionKey}` : " (all competitions)"}.`);
  const catalogueResponse = await pitch("/leagues");
  const catalogue = catalogueResponse.data?.leagues || [];
  if (!Array.isArray(catalogue)) throw new Error("Unexpected PitchAPI league catalogue response.");

  const totals = { competitions: 0, teams: 0, matches: 0, created: 0, updated: 0, skippedLeagues: 0 };
  const aggregateByCompetition = new Map();

  for (const target of selectedTargets) {
    const league = pickLeague(catalogue, target);
    if (!league) {
      totals.skippedLeagues += 1;
      continue;
    }
    const season = selectSeason(league);
    if (!season) {
      console.warn(`Skipping ${league.name}: season ${SEASON_TARGET} is not listed by PitchAPI.`);
      totals.skippedLeagues += 1;
      continue;
    }

    const matchesResponse = await pitch(`/leagues/${encodeURIComponent(league.id)}/matches?season=${encodeURIComponent(season)}&status=all`);
    const matches = matchesResponse.data?.matches || [];
    if (!Array.isArray(matches)) throw new Error(`Unexpected match list for ${league.name}.`);

    const stableFixtureIdentity = ["super-lig", "saudi-pro-league"].includes(target.key);
    const uniqueMatches = deduplicateMatches(matches, league.name, stableFixtureIdentity);
    // These 18-club domestic leagues use a 34-round, 306-match format.
    if (["super-lig", "saudi-pro-league"].includes(target.key)) {
      const uniqueTeamIds = new Set(
        uniqueMatches.flatMap((match) => [match.home_team?.id, match.away_team?.id].filter(Boolean))
      );
      if (uniqueMatches.length > 306 || uniqueTeamIds.size > 18) {
        throw new Error(
          `Schedule validation failed for ${league.name}: ${uniqueMatches.length} unique fixtures and ${uniqueTeamIds.size} teams; expected at most 306 fixtures and 18 teams. No records were written for this competition.`
        );
      }
    }

    let result = await upsert("competitions", league.id, {
      provider_id: league.id,
      name: league.name,
      country: league.country_code || null,
      code: target.key,
      season,
      active: true,
    });
    totals[result] += 1;
    totals.competitions += 1;

    const teamsSeen = new Map();
    const stats = new Map();
    for (const match of uniqueMatches) {
      const home = match.home_team;
      const away = match.away_team;
      if (!home?.id || !away?.id) {
        console.warn(`Skipping malformed match in ${league.name}.`);
        continue;
      }
      teamsSeen.set(home.id, home);
      teamsSeen.set(away.id, away);

      for (const team of [home, away]) {
        const teamId = teamRowId(league.id, team.id);
        const teamResult = await upsert("teams", teamId, {
          provider_id: team.id,
          name: team.name,
          short_name: team.short_name || team.name,
          competition_id: league.id,
          season,
        });
        totals[teamResult] += 1;
      }

      const kickoff = toIso(match.time_utc, match.date);
      if (!kickoff) {
        console.warn(`Skipping match ${match.id}: no kickoff timestamp.`);
        continue;
      }
      const matchResult = await upsert("matches", match.id, {
        provider_id: match.id,
        competition_id: league.id,
        season,
        home_team_id: teamRowId(league.id, home.id),
        away_team_id: teamRowId(league.id, away.id),
        kickoff_at: kickoff,
        status: match.status || "unknown",
        home_score: numeric(match.score_home),
        away_score: numeric(match.score_away),
        updated_at: new Date().toISOString(),
      });
      totals[matchResult] += 1;
      totals.matches += 1;

      if (Number.isInteger(match.score_home) && Number.isInteger(match.score_away)) {
        const homeStat = stats.get(home.id) || { played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, homePlayed: 0, homeGF: 0, homeGA: 0, awayPlayed: 0, awayGF: 0, awayGA: 0 };
        const awayStat = stats.get(away.id) || { played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, homePlayed: 0, homeGF: 0, homeGA: 0, awayPlayed: 0, awayGF: 0, awayGA: 0 };
        homeStat.played += 1; homeStat.gf += match.score_home; homeStat.ga += match.score_away;
        homeStat.homePlayed += 1; homeStat.homeGF += match.score_home; homeStat.homeGA += match.score_away;
        awayStat.played += 1; awayStat.gf += match.score_away; awayStat.ga += match.score_home;
        awayStat.awayPlayed += 1; awayStat.awayGF += match.score_away; awayStat.awayGA += match.score_home;
        if (match.score_home > match.score_away) { homeStat.won += 1; homeStat.points = (homeStat.points || 0) + 3; awayStat.lost += 1; }
        else if (match.score_home < match.score_away) { awayStat.won += 1; awayStat.points = (awayStat.points || 0) + 3; homeStat.lost += 1; }
        else { homeStat.drawn += 1; awayStat.drawn += 1; homeStat.points = (homeStat.points || 0) + 1; awayStat.points = (awayStat.points || 0) + 1; }
        stats.set(home.id, homeStat);
        stats.set(away.id, awayStat);
      }
    }

    for (const [providerTeamId, team] of teamsSeen) {
      const stat = stats.get(providerTeamId);
      if (!stat) continue;
      const teamId = teamRowId(league.id, providerTeamId);
      const points = stat.points || 0;
      const row = {
        competition_id: league.id,
        team_id: teamId,
        played: stat.played,
        won: stat.won,
        drawn: stat.drawn,
        lost: stat.lost,
        goals_for: stat.gf,
        goals_against: stat.ga,
        goal_difference: stat.gf - stat.ga,
        points,
        updated_at: new Date().toISOString(),
      };
      const standingResult = await upsert("standings", `${league.id}_${providerTeamId}`, row);
      totals[standingResult] += 1;
      const seasonResult = await upsert("team_season_stats", `${league.id}_${providerTeamId}_${season.replace(/[^a-zA-Z0-9]/g, "")}`, {
        competition_id: league.id,
        team_id: teamId,
        season,
        home_played: stat.homePlayed,
        home_goals_for: stat.homeGF,
        home_goals_against: stat.homeGA,
        away_played: stat.awayPlayed,
        away_goals_for: stat.awayGF,
        away_goals_against: stat.awayGA,
        home_xg: null,
        away_xg: null,
        home_xga: null,
        away_xga: null,
        updated_at: new Date().toISOString(),
      });
      totals[seasonResult] += 1;
    }

    // Clean up pre-existing duplicate rows for every competition.
    // Most leagues distinguish the two home/away legs by kickoff date;
    // Saudi and Turkish single-round pairings are unique by ordered teams.
    await removeStoredDuplicates(league.id, season);
    console.log(`${league.name} (${season}): ${uniqueMatches.length} unique fixtures/results from ${matches.length} provider records, ${teamsSeen.size} teams.`);
  }

  for (const table of ["competitions", "teams", "matches", "standings", "team_season_stats"]) {
    await setPublicRead(table);
  }

  console.log(JSON.stringify({ ...totals, season: SEASON_TARGET }, null, 2));
  console.log("Sync complete. xG fields remain null until a separate match-statistics sync is added; no values were fabricated.");
}

main().catch((error) => {
  console.error(error.message);
  if (error.status) console.error(`HTTP status: ${error.status}`);
  if (error.code) console.error(`Provider error: ${error.code}`);
  process.exitCode = 1;
});
