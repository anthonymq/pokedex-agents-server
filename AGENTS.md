# pokedex-agents-server

The Pokedex game for coding agents: rules, save and a local HTTP/WebSocket API, shared by pokemon-rex and pokemon-herdr.

## The three repos

| Repo | Local path | Role |
|---|---|---|
| pokedex-agents-server (github.com/anthonymq/pokedex-agents-server) | `~/workspace-perso/pokedex-agents-server` | The only process that runs the game rules. Bun, 127.0.0.1:7151. Save: `~/.local/state/pokedex-agents-server/shared.json`. |
| pokemon-rex (github.com/anthonymq/pokemon-rex) | `~/.config/rex/pokedex` | Rex client. The checkout is also the live install. |
| pokemon-herdr (github.com/anthonymq/pokemon-herdr) | `~/workspace-perso/pokemon-herdr` | Herdr client. The checkout is not live: the mods run from `~/.config/herdr-app/mods/pokedex-*`. |

- Neither app depends on the other. Whichever app needs the server starts it; a second copy exits at once.
- A rule change belongs in the server's `src/game.js`. The apps only read the game and send actions (`POST /call`, `POST /share`).
- The apps keep read-only copies of the server's `game.js` and `pokemon.js`, and every Herdr mod keeps a copy of `mods/pokedex-agents/server.js`. Never edit a copy: change the source, then run `scripts/sync-game.sh` in the app repo. `scripts/sync-game.sh --check` is what Herdr's CI runs.

## Changing things safely

- Before any write to the live save (a live Herdr mod, a running server, a real Rex pane), copy `~/.local/state/pokedex-agents-server/shared.json` aside first, not after.
- For experiments use an isolated server: `POKEDEX_STATE=<tmp dir> POKEDEX_PORT=7199`. Test panes in a live Rex are seen by the real daemon and change the real save.
- The running server only picks up new code after a restart. Its pid is in `~/.local/state/pokedex-agents-server/server.json`; start it again with `bun bin/pokedex-agents-server.js` from the server repo.
- When an app starts using a new server route, push the server first.
- Anything shared publicly (the X post, the share card) shows Pokemon, levels and totals, never project names or paths: those include work repos.

## This repo

- `src/game.js` holds the rules, `src/store.js` the save, `src/server.js` the API (`/state`, `/events`, `/ws`, `POST /call`, `POST /share`), `src/merge.js` save merging and `src/share.js` the X post text and the share-card PNG.
- Tests: `bun run test` (`bun test --isolate`). They start a server on a free port with its state in a temp folder. Plain `bun test` shares one process across files, so the game tests' `mock.module("herdr")`, or a store opened before `POKEDEX_STATE` is set, leaks into the server tests depending on file order.
- After changing `game.js` or `pokemon.js`, run `scripts/sync-game.sh` in both app repos (`POKEDEX_SERVER_DIR` points them here) and commit those copies too.
- Bump `RULES_VERSION` in `game.js` with any change to what the rules compute: the apps compare it with the server's (`/version`, and `view` in the state) and warn when they differ.
- Project keys in the save are hashes (`src/keys.js`). The readable names (repo paths, Herdr space names) live only in `local.json` and the hashing key in `secret`, both in the state folder: never copy them anywhere shared.
- For an isolated server, set `POKEDEX_STATE` and `POKEDEX_PORT` in the shell that starts it, not inside a script: a server an app spawns doesn't inherit variables changed in-process, and would open the real save.
- Commit messages: a plain sentence, no prefix.
