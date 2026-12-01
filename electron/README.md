# Wired desktop app

Electron shell around your Wired server (Windows, macOS, Linux).

- Run it: `cd electron && npm install && npm start` (set `WIRED_URL=https://your.server` to skip the connect screen,
  or put the address in `config.json` before building).
- Build installers: `npm run dist` (on the OS you target), or push a tag `desktop-v1.0.0`: the GitHub workflow builds all
  three and attaches them to a release. The downloads page (`/downloads`) links to that release.
- To host the installers yourself, drop them in `downloads/` at the repo root (same file names); the page prefers them.
- The page is hidden inside the app (its user-agent contains `WiredDesktop/`).
