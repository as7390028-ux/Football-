# Football

A mobile-first football statistics and educational modelling website for the 2026/27 season.

## Stack
- GitHub Pages static frontend
- Appwrite database
- PitchAPI football data provider
- Poisson and Dixon–Coles educational models

## Current status
The initial static frontend and model calculators are being scaffolded. Live data is not connected until the Appwrite project details and PitchAPI credentials are configured. Never put provider or Appwrite server API keys in browser code.

## Preview
Open `index.html` in a browser.

## Deployment
A GitHub Actions workflow publishes the repository root to GitHub Pages on pushes to `main`. Enable Pages in Settings → Pages → Build and deployment → GitHub Actions if required.

## Database
See [docs/DATABASE.md](docs/DATABASE.md) for the proposed Appwrite collections.
