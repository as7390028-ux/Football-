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
- A chronological out-of-sample model backtest with accuracy, Brier score, log loss, and goal MAE

The backtest trains on earlier completed matches only and evaluates later matches in date order. Its current rho value is fixed by the calculator setting; it is not automatically fitted.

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
