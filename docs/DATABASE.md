# Neon database plan

Neon PostgreSQL is the only database for the Football project. Appwrite is not used.

## Connection

Store the Neon connection string in the GitHub Actions repository secret `DATABASE_URL`. Store the PitchAPI key in `PITCHAPI_API_KEY`. Neither value belongs in source code, frontend JavaScript, or public JSON files.

## Schema

Use the `football` PostgreSQL schema with these logical tables:

- `competitions`
- `teams`
- `matches`
- `team_match_stats`
- `standings`
- `team_season_stats`
- `model_runs`
- `sync_runs`

Provider identifiers should be unique where available. Use idempotent upserts so re-running an import does not create duplicate records. Keep unavailable provider metrics null rather than inventing values.

## GitHub Pages data flow

GitHub Pages is static hosting and cannot safely query Neon directly. A GitHub Actions workflow must connect to Neon server-side, export selected public fields into JSON snapshots under `public/data/`, and then allow the Pages workflow to deploy the static site.

The browser must never receive `DATABASE_URL` or `PITCHAPI_API_KEY`.

## Import and refresh

The fresh import should populate the Neon tables from PitchAPI, verify row counts and key relationships, and export the snapshots. Scheduled refreshes should use bounded requests and retries, respect the PitchAPI plan limits, and log import status in `sync_runs`.

## Snapshot files

The static frontend reads JSON files with matching names from `public/data/`. These are generated outputs, not the source of truth. Neon remains the source of truth.
