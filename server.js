
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/health", (req, res) => res.json({ ok: true }));

const rooms = new Map();
const WIDTH = 900;
const FLOOR = 320;
const ROUND_TIME = 90;

function makeCode() {
    let code;
    do {
        code = String(Math.floor(1000 + Math.random() * 9000));
    } while (rooms.has(code));
    return code;
}

function makeFighter(slot, name) {
    return {
        slot,
        name,
        x: slot === 0 ? 180 : 675,
        y: FLOOR,
        vy: 0,
        hp: 100,
        energy: 0,
        facing: slot === 0 ? 1 : -1,
        action: "idle",
        shield: false,
        inputs: {},
        cooldown: 0,
        attackTime: 0,
        dashTime: 0,
        hitFlash: 0
    };
}

function publicFighter(p) {
    return {
        name: p.name,
        x: p.x,
        y: p.y,
        hp: p.hp,
        energy: p.energy,
        facing: p.facing,
        action: p.action,
        shield: p.shield,
        hitFlash: p.hitFlash
    };
}

function sendRoom(room) {
    io.to(room.code).emit("room:update", {
        players: room.players.map(p => p ? { name: p.name } : null)
    });
}

function startGame(room) {
    if (room.started || !room.players[0] || !room.players[1]) return;

    room.started = true;
    room.time = ROUND_TIME;
    room.round = 1;
    room.over = false;
    room.fighters = [
        makeFighter(0, room.players[0].name),
        makeFighter(1, room.players[1].name)
    ];

    io.to(room.code).emit("game:start", {
        round: room.round,
        time: room.time
    });

    sendState(room);
}

function sendState(room) {
    if (!room.fighters) return;
    io.to(room.code).emit("game:state", {
        players: room.fighters.map(publicFighter),
        time: room.time,
        round: room.round,
        over: room.over
    });
}

function hitTarget(attacker, target, damage, range) {
    if (attacker.cooldown > 0 || attacker.attackTime > 0) return;

    attacker.cooldown = 22;
    attacker.attackTime = 12;
    attacker.action = "punch";
    attacker.energy = Math.min(100, attacker.energy + 12);

    const distance = Math.abs(attacker.x - target.x);
    const inFront = (target.x - attacker.x) * attacker.facing > 0;

    if (distance < range && inFront && !target.shield) {
        target.hp = Math.max(0, target.hp - damage);
        target.hitFlash = 9;
        target.x += attacker.facing * 24;
    }
}

function updateRoom(room) {
    if (!room.started || room.over || !room.fighters) return;

    room.time = Math.max(0, room.time - 1 / 30);

    const [a, b] = room.fighters;

    for (const p of room.fighters) {
        const enemy = room.fighters[1 - p.slot];
        const input = p.inputs;

        p.cooldown = Math.max(0, p.cooldown - 1);
        p.attackTime = Math.max(0, p.attackTime - 1);
        p.hitFlash = Math.max(0, p.hitFlash - 1);
        p.dashTime = Math.max(0, p.dashTime - 1);

        p.shield = !!input.shield;

        if (p.attackTime === 0 && !p.shield) p.action = "idle";

        if (input.left) {
            p.x -= p.dashTime > 0 ? 12 : 5;
            p.facing = -1;
        }
        if (input.right) {
            p.x += p.dashTime > 0 ? 12 : 5;
            p.facing = 1;
        }

        if (input.jump && p.y >= FLOOR) {
            p.vy = -15;
            p.action = "jump";
            input.jump = false;
        }

        if (p.y < FLOOR || p.vy < 0) {
            p.y += p.vy;
            p.vy += 0.8;
            if (p.y >= FLOOR) {
                p.y = FLOOR;
                p.vy = 0;
            }
        }

        if (input.dash && p.dashTime === 0) {
            p.dashTime = 9;
            p.energy = Math.min(100, p.energy + 4);
            input.dash = false;
        }

        if (input.punch) {
            hitTarget(p, enemy, 8, 105);
            input.punch = false;
        }

        if (input.blast && p.cooldown === 0 && p.energy >= 15) {
            p.energy -= 15;
            p.cooldown = 35;
            p.attackTime = 18;
            p.action = "blast";

            if (Math.abs(p.x - enemy.x) < 390 &&
                (enemy.x - p.x) * p.facing > 0 &&
                !enemy.shield) {
                enemy.hp = Math.max(0, enemy.hp - 12);
                enemy.hitFlash = 10;
            }
            input.blast = false;
        }

        if (input.ultimate && p.cooldown === 0 && p.energy >= 60) {
            p.energy -= 60;
            p.cooldown = 65;
            p.attackTime = 25;
            p.action = "ultimate";

            if (Math.abs(p.x - enemy.x) < 500 &&
                (enemy.x - p.x) * p.facing > 0 &&
                !enemy.shield) {
                enemy.hp = Math.max(0, enemy.hp - 25);
                enemy.hitFlash = 14;
            }
            input.ultimate = false;
        }

        p.x = Math.max(35, Math.min(WIDTH - 80, p.x));
    }

    if (a.hp <= 0 || b.hp <= 0 || room.time <= 0) {
        room.over = true;
        let winner = "DRAW";
        if (a.hp > b.hp) winner = a.name;
        if (b.hp > a.hp) winner = b.name;
        io.to(room.code).emit("game:over", { winner });
    }

    sendState(room);
}

function leaveRoom(socket) {
    const code = socket.data.roomCode;
    if (!code) return;

    const room = rooms.get(code);
    socket.data.roomCode = null;

    if (!room) return;

    const slot = room.players.findIndex(p => p && p.id === socket.id);
    if (slot !== -1) room.players[slot] = null;

    socket.leave(code);
    io.to(code).emit("player:left");

    if (!room.players[0] && !room.players[1]) {
        clearInterval(room.loop);
        rooms.delete(code);
    } else {
        clearInterval(room.loop);
        room.started = false;
        room.fighters = null;
        room.over = false;
        sendRoom(room);
    }
}

io.on("connection", socket => {

    socket.on("room:create", (data, callback) => {
        const code = makeCode();
        const name = String(data?.name || "Player 1").slice(0, 18);

        const room = {
            code,
            players: [{ id: socket.id, name }, null],
            fighters: null,
            started: false,
            over: false,
            time: ROUND_TIME,
            round: 1,
            loop: null
        };

        rooms.set(code, room);
        socket.join(code);
        socket.data.roomCode = code;

        room.loop = setInterval(() => updateRoom(room), 1000 / 30);

        if (typeof callback === "function") {
            callback({ ok: true, code, slot: 0 });
        }
        sendRoom(room);
    });

    socket.on("room:join", (data, callback) => {
        const code = String(data?.code || "").replace(/\D/g, "");
        const room = rooms.get(code);

        if (!/^\d{4}$/.test(code) || !room) {
            if (typeof callback === "function") callback({ ok: false, error: "Room not found. Check the 4-digit code." });
            return;
        }

        if (room.players[1]) {
            if (typeof callback === "function") callback({ ok: false, error: "This room is full." });
            return;
        }

        const name = String(data?.name || "Player 2").slice(0, 18);
        room.players[1] = { id: socket.id, name };

        socket.join(code);
        socket.data.roomCode = code;

        if (typeof callback === "function") {
            callback({ ok: true, code, slot: 1 });
        }

        sendRoom(room);
        startGame(room);
    });

    socket.on("player:input", data => {
        const room = rooms.get(socket.data.roomCode);
        if (!room || !room.started || room.over) return;

        const slot = room.players.findIndex(p => p && p.id === socket.id);
        if (slot === -1) return;

        const allowed = ["left", "right", "jump", "punch", "blast", "shield", "dash", "ultimate"];
        if (!allowed.includes(data?.action)) return;

        room.fighters[slot].inputs[data.action] = !!data.pressed;
    });

    socket.on("room:leave", () => leaveRoom(socket));
    socket.on("disconnect", () => leaveRoom(socket));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log("TOLTU VS ROBSAN running on port " + PORT);
});
