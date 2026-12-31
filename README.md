# Football

A mobile-first football statistics and educational modelling website focused on the 2026/27 season.

## Stack

- Next.js 15 and React 19
- Static export hosted on GitHub Pages
- Neon PostgreSQL as the database
- PitchAPI as the upstream football data provider
- Poisson and Dixon–Coles statistical models

## Live site

https://as7390028-ux.github.io/Football-/

## Current application

The production interface is implemented in `app/page.tsx`. The older root-level `index.html` is not the deployed application.

The interface includes competition summaries, league tables, team statistics, fixtures and results, match details, a manual/team-based educational model calculator, and chronological model validation.

## Data architecture

GitHub Pages is static hosting and cannot safely connect directly to Neon using a private database credential. Neon must only be accessed from GitHub Actions or another trusted server-side process.

The intended data flow is:

1. GitHub Actions imports and updates provider data in Neon using the `DATABASE_URL` and `PITCHAPI_API_KEY` repository secrets.
2. A trusted export step writes public, read-only JSON snapshots to `public/data/`.
3. GitHub Pages publishes those snapshots.
4. The browser reads the published snapshots and never receives database credentials.

The current snapshot files are empty placeholders until the new Neon import/export workflow is installed and run. The frontend will therefore show no imported records yet.

## Snapshot tables

- `competitions`
- `teams`
- `matches`
- `standings`
- `team_season_stats`
- `team_match_stats`
- `model_runs`
- `sync_runs`

## Development

Requirements: Node.js 22 or compatible current LTS and npm.

```bash
npm install
npm run dev
npm run build
```

The GitHub Actions Pages workflow builds the static export and deploys `out/` to GitHub Pages on pushes to `main`.

## Security

- Keep `DATABASE_URL` and `PITCHAPI_API_KEY` in GitHub Actions secrets only.
- Never put database credentials or provider API keys in frontend code or published JSON.
- Only publish fields intended to be publicly readable.
