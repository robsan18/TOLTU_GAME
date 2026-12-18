TOLTU VS ROBSAN ONLINE - QUICK SETUP

WHAT THIS IS
A small two-phone internet multiplayer starter project using Node.js, Express and Socket.IO.
Both players open the same hosted website. One creates a room and shares the room code.

RUN ON YOUR COMPUTER
1. Install Node.js (LTS) from https://nodejs.org/
2. Extract this ZIP.
3. Open a terminal in the extracted folder.
4. Run: npm install
5. Run: npm start
6. Open http://localhost:3000

IMPORTANT: localhost only works on the same device. To play from two different phones over the internet,
deploy this folder to a Node.js host that supports persistent WebSocket connections, such as Render.
Create a Web Service from your GitHub repository:
- Build command: npm install
- Start command: npm start
- The host will provide a public HTTPS URL.
Both phones open that URL.

HOW TO PLAY
1. Phone 1 enters a name and taps CREATE ROOM.
2. Share the room code with Phone 2.
3. Phone 2 enters its name and code, then taps JOIN ROOM.
4. Both players enter the game.

KNOWN LIMITATIONS / IMPORTANT
This is a starter multiplayer prototype, not a finished competitive game.
For safety and simplicity, the initial game uses basic prototype movement and attacks.
The room server relays player inputs and Player 1 sends the prototype game state.
Before public release, improve server-authoritative simulation, input validation,
reconnection handling, rate limiting, room expiry, and anti-cheat protection.
The 120 Hz display target is not guaranteed; this prototype sends network updates at 30 Hz.
Internet hosting is required for phones in different locations.
