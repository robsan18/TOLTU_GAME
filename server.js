
"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    cors: { origin: "*" },
    pingInterval: 25000,
    pingTimeout: 20000,
    maxHttpBufferSize: 1e6
});

const PORT = process.env.PORT || 3000;
const rooms = new Map();

app.use(express.static(__dirname));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (req, res) => {
    res.json({
        ok: true,
        status: "TOLTU VS ROBSAN CYBER ARENA V2 ONLINE",
        rooms: rooms.size
    });
});

const INPUT_KEYS = [
    "left", "right", "jump", "dash",
    "punch", "blast", "shield", "ultimate"
];

const ACTIONS = [
    "idle", "run", "jump", "dash",
    "punch", "blast", "shield", "ultimate"
];

/* UTILITIES */

function cleanCode(value) {
    return String(value || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 6);
}

function cleanName(value, fallback) {
    const name = String(value || fallback)
        .replace(/[<>]/g, "")
        .trim()
        .slice(0, 16);

    return name || fallback;
}

function generateRoomCode() {
    const characters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    let code;

    do {
        code = "";

        for (let i = 0; i < 6; i++) {
            code += characters[
                Math.floor(Math.random() * characters.length)
            ];
        }
    } while (rooms.has(code));

    return code;
}

function safeNumber(value, fallback, min, max) {
    const number = Number(value);

    if (!Number.isFinite(number)) return fallback;

    return Math.max(min, Math.min(max, number));
}

/* GAME */

function createGame() {
    return {
        status: "playing",
        tick: 0,
        time: 90,
        winner: null,

        fighters: [
            {
                x: 180,
                y: 0,
                vx: 0,
                vy: 0,
                hp: 100,
                energy: 100,
                face: 1,
                action: "idle",
                cool: 0,
                shield: 0,
                jumps: 0,
                combo: 0,
                comboTime: 0,
                score: 0
            },
            {
                x: 770,
                y: 0,
                vx: 0,
                vy: 0,
                hp: 100,
                energy: 100,
                face: -1,
                action: "idle",
                cool: 0,
                shield: 0,
                jumps: 0,
                combo: 0,
                comboTime: 0,
                score: 0
            }
        ]
    };
}

function safeInput(input) {
    const result = {};

    for (const key of INPUT_KEYS) {
        result[key] = !!(input && input[key]);
    }

    return result;
}

function safeGameState(state) {
    if (
        !state ||
        !Array.isArray(state.fighters) ||
        state.fighters.length !== 2
    ) {
        return null;
    }

    const fighters = state.fighters.map(f => {
        if (!f || typeof f !== "object") return null;

        return {
            x: safeNumber(f.x, 180, 0, 950),
            y: safeNumber(f.y, 0, -200, 0),
            vx: safeNumber(f.vx, 0, -20, 20),
            vy: safeNumber(f.vy, 0, -20, 20),

            hp: safeNumber(f.hp, 100, 0, 100),
            energy: safeNumber(f.energy, 100, 0, 100),

            face: Number(f.face) < 0 ? -1 : 1,

            action: ACTIONS.includes(f.action)
                ? f.action
                : "idle",

            cool: safeNumber(f.cool, 0, 0, 10),
            shield: safeNumber(f.shield, 0, 0, 10),
            jumps: safeNumber(f.jumps, 0, 0, 2),
            combo: safeNumber(f.combo, 0, 0, 100),
            comboTime: safeNumber(f.comboTime, 0, 0, 10),
            score: safeNumber(f.score, 0, 0, 100000)
        };
    });

    if (fighters.some(f => !f)) return null;

    return {
        status: state.status === "finished"
            ? "finished"
            : "playing",

        tick: safeNumber(state.tick, 0, 0, 100000000),
        time: safeNumber(state.time, 90, 0, 90),

        fighters,

        winner:
            state.winner === 0 || state.winner === 1
                ? state.winner
                : null
    };
}

/* ROOM INFORMATION */

function publicState(room) {
    return {
        code: room.code,

        players: room.players.map(player => {
            if (!player) return null;

            return {
                name: player.name,
                ready: true
            };
        }),

        state: room.state
    };
}

function sendRoom(room) {
    io.to(room.code).emit("room:update", publicState(room));
}

function getRoom(socket) {
    const code = socket.data.room;

    if (!code) return null;

    const room = rooms.get(code);

    if (!room) return null;

    const slot = socket.data.slot;

    if (slot !== 0 && slot !== 1) return null;

    const player = room.players[slot];

    if (!player || player.id !== socket.id) return null;

    return room;
}

function startIfReady(room) {
    if (!room.players[0] || !room.players[1]) return;

    room.state = createGame();
    room.startedAt = Date.now();
    room.lastUpdate = 0;
    room.inputs = [{}, {}];
    room.rematchVotes.clear();

    sendRoom(room);

    io.to(room.code).emit("game:start", room.state);

    console.log("MATCH STARTED:", room.code);
}

/* LEAVE ROOM */

function leaveRoom(socket) {
    const room = getRoom(socket);

    if (!room) return;

    const code = room.code;
    const slot = socket.data.slot;

    room.players[slot] = null;
    room.inputs[slot] = {};

    socket.leave(code);

    delete socket.data.room;
    delete socket.data.slot;

    io.to(code).emit("player:left");

    console.log("PLAYER LEFT:", code, "SLOT:", slot);

    if (!room.players[0] && !room.players[1]) {
        rooms.delete(code);
        console.log("ROOM DELETED:", code);
        return;
    }

    room.state = {
        status: "waiting",
        tick: 0,
        time: 90,
        fighters: [],
        winner: null
    };

    room.rematchVotes.clear();

    sendRoom(room);
}

/* SOCKET CONNECTIONS */

io.on("connection", socket => {

    console.log("PLAYER CONNECTED:", socket.id);

    /* CREATE ROOM */

    socket.on("room:create", (data = {}, callback = () => {}) => {

        if (socket.data.room) {
            return callback({
                ok: false,
                error: "You are already in a room."
            });
        }

        const code = generateRoomCode();

        const room = {
            code,

            players: [
                {
                    id: socket.id,
                    name: cleanName(data.name, "Robsan")
                },
                null
            ],

            state: {
                status: "waiting",
                tick: 0,
                time: 90,
                fighters: [],
                winner: null
            },

            inputs: [{}, {}],

            lastUpdate: 0,
            startedAt: null,
            rematchVotes: new Set()
        };

        rooms.set(code, room);

        socket.join(code);

        socket.data.room = code;
        socket.data.slot = 0;

        console.log("ROOM CREATED:", code);

        // Return the room code to the creator.
        callback({
            ok: true,
            code: code,
            slot: 0
        });

        sendRoom(room);
    });

    /* JOIN ROOM */

    socket.on("room:join", (data = {}, callback = () => {}) => {

        if (socket.data.room) {
            return callback({
                ok: false,
                error: "Leave your current room first."
            });
        }

        const code = cleanCode(data.code);
        const room = rooms.get(code);

        if (!room) {
            return callback({
                ok: false,
                error: "Room not found. Check the code."
            });
        }

        if (room.players[1]) {
            return callback({
                ok: false,
                error: "This room already has two players."
            });
        }

        room.players[1] = {
            id: socket.id,
            name: cleanName(data.name, "Player 2")
        };

        socket.join(code);

        socket.data.room = code;
        socket.data.slot = 1;

        console.log("PLAYER JOINED:", code);

        callback({
            ok: true,
            code: code,
            slot: 1
        });

        sendRoom(room);

        startIfReady(room);
    });

    /* PLAYER INPUT */

    socket.on("player:input", input => {

        const room = getRoom(socket);

        if (!room || room.state.status !== "playing") return;

        const slot = socket.data.slot;

        room.inputs[slot] = safeInput(input);

        // Player 2 sends controls to Player 1.
        if (slot === 1) {
            socket.to(room.code).volatile.emit("player:input", {
                slot: 1,
                input: room.inputs[1]
            });
        }
    });

    /* PLAYER 1 GAME STATE */

    socket.on("game:state", state => {

        const room = getRoom(socket);

        if (!room || socket.data.slot !== 0) return;

        if (room.state.status !== "playing") return;

        const now = Date.now();

        // Limit network updates.
        if (now - room.lastUpdate < 15) return;

        const safe = safeGameState(state);

        if (!safe) return;

        room.lastUpdate = now;

        const wasPlaying = room.state.status === "playing";

        room.state = safe;

        socket.to(room.code).volatile.emit(
            "game:state",
            room.state
        );

        if (wasPlaying && safe.status === "finished") {
            io.to(room.code).emit("game:over", room.state);

            console.log("MATCH FINISHED:", room.code);
        }
    });

    /* REMATCH */

    socket.on("game:rematch", callback => {

        const room = getRoom(socket);

        if (!room) {
            if (typeof callback === "function") {
                callback({
                    ok: false,
                    error: "Room not found."
                });
            }
            return;
        }

        if (!room.players[0] || !room.players[1]) {
            if (typeof callback === "function") {
                callback({
                    ok: false,
                    error: "Both players must be connected."
                });
            }
            return;
        }

        if (room.state.status !== "finished") {
            if (typeof callback === "function") {
                callback({
                    ok: false,
                    error: "The match is not finished."
                });
            }
            return;
        }

        room.rematchVotes.add(socket.id);

        if (typeof callback === "function") {
            callback({ ok: true });
        }

        if (room.rematchVotes.size === 2) {
            startIfReady(room);
        }
    });

    /* LEAVE */

    socket.on("room:leave", () => {
        leaveRoom(socket);
    });

    /* DISCONNECT */

    socket.on("disconnect", () => {

        console.log("PLAYER DISCONNECTED:", socket.id);

        leaveRoom(socket);
    });
});

/* CLEAN EMPTY ROOMS */

setInterval(() => {

    for (const [code, room] of rooms) {

        if (!room.players[0] && !room.players[1]) {
            rooms.delete(code);
        }

    }

}, 60000);

/* START SERVER */

server.listen(PORT, "0.0.0.0", () => {

    console.log("----------------------------------");
    console.log(" TOLTU VS ROBSAN CYBER ARENA V2");
    console.log(" SERVER ONLINE");
    console.log(" PORT:", PORT);
    console.log("----------------------------------");

});
