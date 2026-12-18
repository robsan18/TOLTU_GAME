const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));
app.get("/health", (_, res) => res.json({ ok: true }));

const rooms = new Map();
const cleanCode = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

function publicState(room) {
  return {
    code: room.code,
    players: room.players.map(p => p ? { name: p.name, ready: true } : null),
    state: room.state
  };
}
function sendRoom(room) {
  io.to(room.code).emit("room:update", publicState(room));
}
function startIfReady(room) {
  if (room.players[0] && room.players[1] && room.state.status !== "playing") {
    room.state = {
      status: "playing", tick: 0,
      fighters: [
        { x: 180, y: 0, hp: 100, energy: 100, face: 1, action: "idle", score: 0 },
        { x: 620, y: 0, hp: 100, energy: 100, face: -1, action: "idle", score: 0 }
      ],
      winner: null
    };
    sendRoom(room);
    io.to(room.code).emit("game:start", room.state);
  }
}

io.on("connection", socket => {
  socket.on("room:create", ({ name } = {}, cb = () => {}) => {
    let code;
    do { code = Math.random().toString(36).slice(2, 6).toUpperCase(); }
    while (rooms.has(code));
    const room = { code, players: [{ id: socket.id, name: String(name || "Toltu").slice(0, 16) }, null],
      state: { status: "waiting", fighters: [], winner: null } };
    rooms.set(code, room);
    socket.join(code);
    socket.data.room = code; socket.data.slot = 0;
    cb({ ok: true, code, slot: 0 });
    sendRoom(room);
  });

  socket.on("room:join", ({ code, name } = {}, cb = () => {}) => {
    code = cleanCode(code);
    const room = rooms.get(code);
    if (!room) return cb({ ok: false, error: "Room not found. Check the code." });
    if (room.players[1]) return cb({ ok: false, error: "This room already has two players." });
    room.players[1] = { id: socket.id, name: String(name || "Robsan").slice(0, 16) };
    socket.join(code);
    socket.data.room = code; socket.data.slot = 1;
    cb({ ok: true, code, slot: 1 });
    sendRoom(room);
    startIfReady(room);
  });

  socket.on("player:input", input => {
    const room = rooms.get(socket.data.room);
    if (!room || room.state.status !== "playing") return;
    const slot = socket.data.slot;
    if (slot !== 0 && slot !== 1) return;
    const allowed = ["left", "right", "jump", "punch", "blast", "shield", "ultimate"];
    const safe = {};
    for (const k of allowed) safe[k] = !!(input && input[k]);
    io.to(room.code).emit("player:input", { slot, input: safe });
  });

  socket.on("game:state", state => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.data.slot !== 0 || room.state.status !== "playing") return;
    if (!state || !Array.isArray(state.fighters) || state.fighters.length !== 2) return;
    room.state = {
      status: state.status === "finished" ? "finished" : "playing",
      tick: Number(state.tick) || 0,
      fighters: state.fighters.map(f => ({
        x: Math.max(0, Math.min(760, Number(f.x) || 0)),
        y: Math.max(-200, Math.min(0, Number(f.y) || 0)),
        hp: Math.max(0, Math.min(100, Number(f.hp) || 0)),
        energy: Math.max(0, Math.min(100, Number(f.energy) || 0)),
        face: f.face < 0 ? -1 : 1,
        action: ["idle","jump","punch","blast","shield","ultimate"].includes(f.action) ? f.action : "idle",
        score: Math.max(0, Number(f.score) || 0)
      })),
      winner: state.winner === 0 || state.winner === 1 ? state.winner : null
    };
    socket.to(room.code).volatile.emit("game:state", room.state);
    if (room.state.status === "finished") io.to(room.code).emit("game:over", room.state);
  });

  socket.on("disconnect", () => {
    const code = socket.data.room;
    const room = rooms.get(code);
    if (!room) return;
    const slot = socket.data.slot;
    if (room.players[slot] && room.players[slot].id === socket.id) room.players[slot] = null;
    io.to(code).emit("player:left");
    if (!room.players[0] && !room.players[1]) rooms.delete(code);
    else { room.state.status = "waiting"; sendRoom(room); }
  });
});

server.listen(PORT, () => console.log(`Toltu vs Robsan server running on ${PORT}`));