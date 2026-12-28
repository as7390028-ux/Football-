# Appwrite database plan

Create a dedicated Appwrite project for **Football**. Keep the PitchAPI secret and Appwrite server API key in a trusted server environment only; never expose either in frontend JavaScript.

## Suggested database
Database: `football_2026_27`

## Collections
- `competitions`: provider_id, name, country, code, season, active
- `teams`: provider_id, name, short_name, competition_id, season
- `matches`: provider_id, competition_id, season, home_team_id, away_team_id, kickoff_at, status, home_score, away_score, updated_at
- `team_match_stats`: match_id, team_id, venue, goals_for, goals_against, xg, xga, shots, shots_on_target, possession, updated_at
- `standings`: competition_id, team_id, played, won, drawn, lost, goals_for, goals_against, goal_difference, points, updated_at
- `team_season_stats`: competition_id, team_id, season, home_played, home_goals_for, home_goals_against, away_played, away_goals_for, away_goals_against, home_xg, away_xg, home_xga, away_xga, updated_at
- `model_runs`: match_id, model, home_lambda, away_lambda, rho, probabilities_json, model_version, created_at
- `sync_runs`: provider, started_at, finished_at, status, records_read, records_written, error_summary

## Indexes and safety
Index provider IDs uniquely where available. Index match season/competition/kickoff and team/season keys. Use idempotent upserts keyed by provider IDs. Track sync cursors and avoid repeatedly reading unchanged rows. Record provider timestamps and data freshness. Store only fields available from the provider; leave unavailable xG fields null rather than fabricating them.

## Data refresh
A scheduled server-side job should fetch only changed/upcoming/recent fixtures, normalize responses, and upsert into Appwrite. Respect PitchAPI rate limits, use bounded batches, retry with backoff, and log each run. Do not run full-season imports on every schedule.

## Required configuration
- Appwrite endpoint
- Appwrite project ID
- Appwrite database ID
- Appwrite server API key with minimum required permissions
- PitchAPI API key and confirmed API base URL/plan

These values should be stored as GitHub Actions secrets or server-side environment variables. Do not commit secret values.
