const endpoint = (process.env.APPWRITE_ENDPOINT || "https://sgp.cloud.appwrite.io/v1").replace(/\/$/, "");
const projectId = process.env.APPWRITE_PROJECT_ID || "6b320dfa00059300888a";
const databaseId = process.env.APPWRITE_DATABASE_ID || "6b320eaf0007e1c5e91a";
const appwriteKey = process.env.APPWRITE_API_KEY;
const pitchKey = process.env.PITCHAPI_API_KEY;
if (!appwriteKey || !pitchKey) throw new Error("Missing APPWRITE_API_KEY or PITCHAPI_API_KEY secret.");

const headers = {
  "Content-Type": "application/json",
  "X-Appwrite-Project": projectId,
  "X-Appwrite-Key": appwriteKey,
  "X-Appwrite-Response-Format": "2.8.0",
};
const db = encodeURIComponent(databaseId);
const table = `/tablesdb/${db}/tables/teams`;

async function appwrite(path, options = {}) {
  const response = await fetch(`${endpoint}${path}`, { ...options, headers: { ...headers, ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || `Appwrite HTTP ${response.status}`);
  return body;
}

async function main() {
  const teams = [];
  for (let offset = 0; ; offset += 100) {
    const page = await appwrite(`${table}/rows?limit=100&offset=${offset}`);
    teams.push(...(page.rows || []));
    if (!page.rows?.length || teams.length >= Number(page.total || 0)) break;
  }

  let updated = 0, missing = 0, failed = 0;
  console.log(`Found ${teams.length} team rows. Fetching official PitchAPI crests.`);
  for (const team of teams) {
    const id = String(team.provider_id || "");
    if (!id) { missing++; continue; }
    try {
      const response = await fetch(`https://api.pitchapi.dev/v1/teams/${encodeURIComponent(id)}`, {
        headers: { "X-API-KEY": pitchKey },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error?.message || `PitchAPI HTTP ${response.status}`);
      const imageUrl = payload?.data?.image_url;
      if (!imageUrl || !/^https:\/\/cdn\.pitchapi\.dev\//i.test(imageUrl)) { missing++; continue; }
      await appwrite(`${table}/rows/${encodeURIComponent(team.$id)}`, {
        method: "PATCH",
        body: JSON.stringify({ data: { image_url: imageUrl } }),
      });
      updated++;
      if (updated % 20 === 0) console.log(`Updated ${updated}/${teams.length} team crests.`);
    } catch (error) {
      failed++;
      console.warn(`Could not update ${team.name || id}: ${error.message}`);
    }
  }
  console.log(JSON.stringify({ total: teams.length, updated, missing, failed }));
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
