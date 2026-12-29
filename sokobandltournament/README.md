# Sokobandl Tournament (`/sokobandltournament/`)

A multiplayer sokoban arena game, called "Fuel Run SUMO" (`sumo.html`) in the bench. This folder only serves it; it is built elsewhere.

## Who owns what

| Piece | Where | Owner |
|---|---|---|
| `index.html`, the whole game in one self-contained file (~4 MB) | generated in the SteamedHams repo, `Web/bench/race-2026-12` | the generator |
| Realtime server, a Cloudflare Worker with one Durable Object per lobby (websockets) | `~/PersonalWebsite/sokobandl-tournament-server`, deployed separately | the server project |
| This README and the site's settings for the folder | this repo | the site |

**Never edit `index.html` by hand.** Rebuild it from the bench and replace the file.
The server is not `sokobandl-api`: that one runs on Vercel, which can't hold live connections.

## Rules for the page

- It must start with `<!DOCTYPE html>`, never with `---`. Without front matter, Jekyll copies
  it byte for byte, so `{{ }}` and `{% %}` inside it are safe.
- It sets its own `<title>`, and `<meta name="robots" content="noindex">` while it is unlisted.
- It shares an origin, and so `localStorage` / `sessionStorage`, with the rest of the site.
  Its keys start with `sokobandltournament:`, never `sokobandl:`, which the daily puzzle uses.
- The server should accept websocket connections from `https://nicholasjj.github.io`, plus
  `http://localhost:4000` and `http://127.0.0.1:4000` for local testing. It also allows
  `http://localhost:8787`, the bench's page server.

## Look

A standalone page (no site header or nav) in the website's style. Sokobandl is pink; the
tournament is purple, built from the site's own `--purple` (#C090E0), `--SatPurple` (#9B50CE)
and `--select` (#5400A3) in `styles.css`.

```css
:root {
  --bg: #e6d3f3;                      /* page background: --purple at 40% on white */
  --ink: #2f1b40;                     /* text */
  --muted: #66497c;                   /* secondary text */
  --link: #5400a3;                    /* links and small coloured text */
  --accent: #9b50ce;                  /* primary buttons (white text), borders, large text */
  --card: rgba(255, 255, 255, 0.86);  /* panels, popups, secondary buttons */
  --line: rgba(84, 0, 163, 0.18);     /* 1px borders */
}
```

- Use `--link`, not `--accent`, for small text on the background: `--accent` is too pale there.
- Font: Ubuntu, falling back to sans-serif, with weight 700 for headings.
- Rounded shapes: pill buttons (999px), 18px panels, soft purple shadows. The board itself stays dark.
- `<meta name="theme-color" content="#e6d3f3">`, so phone toolbars match.

## Routes

- `/sokobandltournament/` always starts a new lobby: a name (up to 10 letters), the player
  count (2 to 20) and an optional password.
- `/sokobandltournament/?l=CODE` joins that lobby. `CODE` is 6 letters.
- `?server=local` uses the dev server on `localhost:8788`, and sticks for the browser tab.
  `?server=live` switches back. Invite links made on a test server carry `&server=`.
  It only works when the page itself is on localhost or a LAN address. On the live site it is
  ignored, so nobody can share a link that sends names and passwords to another server.
  Keep it that way.
- `?offline` plays against CPUs with no server.
- `?log` shows the debugging run log.

In the lobby, anyone can open a share screen with a copy-link button and a QR code. After each
round everyone gets a "rejoin the lobby" button. If nobody rejoins within a minute, the lobby
closes and its link says so.

## Updating it

1. Build the page with the live server's address baked in, from the SteamedHams repo:

   ```bash
   SERVER=https://sokobandl-tournament.orangescone.workers.dev zsh Web/bench/race-2026-12/build_page.sh
   ```

   Then copy `sumo.html` here as `index.html`. Without `SERVER`, `window.RACE_SERVER` is empty:
   new lobbies fall back to offline play, and invite links say the server isn't set up.
2. If the page and server changed together, deploy the server first.
3. Commit this folder and push. GitHub Pages caches for 10 minutes, so for a while some players
   may still have the previous page. The page sends a protocol version, and an out-of-date one gets a "reload" screen.

Git stores each build as a difference from the last one, so small code changes add only a few KB.
A build with a new puzzle pack can add about 1 MB for good. Commit tested builds only.
