# Changelog

Player-facing notes for each release are in its GitHub release; this file is for developers.
`git cliff` (see `cliff.toml`) can draft entries from the commits.

## [unreleased]

### Layout

- The repo now follows [dr2c-mod-loader](https://github.com/sevenshape/dr2c-mod-loader)'s layout: `index.js`
  (the entry) and `src/` at the root (was `frida/src/`), the tools in `utils/` (`spawn.py`; `pack.py`, was
  `tools/package.py`; `test.js`), `package.json` at the root with npm scripts (`build`, `test`, `dev`,
  `bench`, `build:package`), `jsconfig.json` / `tsconfig.json` with `@types/frida-gum`, and `cliff.toml`.
  `frida/README.md` moved to `docs/js-host.md`.
- `npm run build` builds `dist/main.js` with frida-compile (frida-tools 14.10.2, Frida 17.11.0) instead of
  `frida/tools/bundle.js`'s plain script (`frida/dist/index.js`). The package and the dev runner use
  `dist/main.js`. That format can't be run as a dr2c-mod-loader nested mod.
- CI installs the pinned frida-tools, builds, and runs every test (`npm test`), not only the protocol tests.
