# Match & Score

A real-time multiplayer browser party game.

## What is included

- 4-letter room codes
- Host controls
- Prompt submission with optional timer
- Random prompt selection from unused prompt pool
- Hidden answer phase
- Matching phase with a shared countdown
- Duplicate answers merged into one visible answer with multiple match slots
- Cumulative scoreboard
- Late joining only between rounds
- Mobile-friendly responsive UI
- Reconnect-friendly session key stored in localStorage

## Tech

- Node.js
- Express
- Socket.IO
- Vanilla HTML/CSS/JS frontend served by the same server

## Run locally

1. Install Node.js 18+
2. In the project folder, run:

```bash
npm install
npm start
```

3. Open:

```text
http://localhost:3000
```

## Notes

- This version stores all rooms and game state in memory.
- If the server restarts, active rooms are lost.
- For production, use HTTPS and a process manager.
- For multi-instance deployment, you would need shared state and the Socket.IO scaling setup.

## Files

- `server.js` — server, rooms, phases, scoring, sockets
- `public/index.html` — app layout
- `public/styles.css` — responsive polished UI
- `public/app.js` — client state, rendering, socket events
