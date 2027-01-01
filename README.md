# Football

A mobile-first football statistics website focused on the 2026/27 season.

## Live site

https://as7390028-ux.github.io/Football-/

## Stack

- Next.js 15 and React 19
- Static export hosted on GitHub Pages
- Neon PostgreSQL for the source database
- PitchAPI for football data
- GitHub Actions for scheduled imports and snapshot publishing

## Data architecture

GitHub Pages is static hosting and does not connect directly to Neon. Database credentials stay inside GitHub Actions secrets.

1. GitHub Actions imports season data from PitchAPI into Neon.
2. The export step publishes read-only JSON snapshots in `public/data/`.
3. GitHub Pages deploys the static website.
4. The browser reads the published snapshots and never receives database credentials.

The import workflow runs every six hours and can also be started manually from the repository's Actions tab.

## Published snapshot tables

- `competitions`
- `teams`
- `matches`
- `team_match_stats`
- `standings`
- `team_season_stats`

## Latest verified dataset

The latest verified export contains:

- 11 competitions
- 258 teams
- 3,066 fixtures and results
- 3,060 team-match-stat records
- 258 standings records
- 258 team-season-stat records

The fixture set is deduplicated by home/away team pairing within each competition.

## Manual data changes

The public website is read-only. Manual fixture or result entry is not enabled because a static browser app cannot safely write to Neon. A trusted server-side write service is required before this can be offered.

## Development

Requirements: Node.js 22 or compatible current LTS and npm.

```bash
npm install
npm run dev
npm run build
```

## Security

- Keep `DATABASE_URL` and `PITCHAPI_API_KEY` in GitHub Actions secrets only.
- Never put database credentials or provider API keys in frontend code or published JSON.
- Publish only fields intended to be publicly readable.
