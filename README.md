# Football

A mobile-first football statistics and educational modelling website focused on the 2026/27 season.

## Stack

- Next.js 15 and React 19
- Static export hosted on GitHub Pages
- Appwrite TablesDB for football data
- PitchAPI as the intended upstream football data provider
- Poisson and Dixon–Coles statistical models

## Live site

https://as7390028-ux.github.io/Football-/

## Current application

The production interface is implemented in `app/page.tsx`. The older root-level `index.html` is not the deployed application.

The current interface includes:

- Overview and competition summaries
- League tables and league-level home/away goal averages
- Team directory and 2026/27 team-season statistics
- Fixture and result search with match details
- A manual and team-based Poisson/Dixon–Coles model calculator
- A chronological out-of-sample model backtest with fitted Dixon–Coles parameters, calibration, Brier score, log loss, 1X2 accuracy, and goal MAE

The chronological backtest fits Dixon–Coles parameters separately for each competition using only earlier completed matches, with a 180-day half-life for time weighting. Matches on the same UTC date are evaluated together so later results from that date cannot leak into training. It reports 1X2 accuracy, Brier score, log loss, expected-goals error, and calibration against league-average and team-rate baselines. Results are descriptive historical evaluation, not a guarantee of future performance.

## Data connection

The frontend currently reads these Appwrite TablesDB tables:

- `competitions`
- `teams`
- `matches`
- `standings`
- `team_season_stats`
- `team_match_stats`

The browser sends the Appwrite endpoint and project ID as public client configuration and reads rows using the Appwrite project's table permissions. No Appwrite server API key or PitchAPI secret should be placed in browser code.

The presence of the Appwrite client integration in the source does not by itself guarantee that data is available. The Appwrite project must contain the expected 2026/27 rows, table IDs/attributes must match the app's queries, and read permissions must allow the intended access. Runtime data loading should be verified in the live site.

## Data refresh automation

- `sync-pitchapi.yml` refreshes competition, team, fixture, result, standings, and team-season records daily at 03:00 UTC and can also be run manually.
- `sync-match-stats.yml` refreshes recent match statistics daily at 03:35 UTC and can also be run manually for a selected competition or the full season.
- Code pushes do not automatically launch a full-season match-statistics reimport. This avoids unexpectedly consuming provider quota during ordinary website updates.
- Check the Actions tab after scheduled runs. A green workflow confirms the job completed, not that every provider field was available; missing xG remains null rather than being fabricated.

## Development

Requirements: Node.js 22 or compatible current LTS and npm.

```bash
npm install
npm run dev
```

Create a production static export:

```bash
npm run build
```

The GitHub Actions workflow builds the Next.js application and deploys the generated `out/` directory to GitHub Pages on pushes to `main`.

## Database reference

See [docs/DATABASE.md](docs/DATABASE.md) for the Appwrite data model and safe data-refresh guidance.

## Security notes

- Never commit API keys, passwords, or private credentials.
- Never expose an Appwrite server API key or PitchAPI key in client-side code.
- GitHub Pages is static hosting; it does not provide a private server runtime for secret-bearing API calls.
- Only publish data that is intended to be publicly readable.
