
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    cors: { origin: "*" },
    pingInterval: 25000,
    pingTimeout: 60000
});

app.use(express.static(__dirname));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (req, res) => {
    res.json({ ok: true, game: "TOLTU VS ROBSAN V10" });
});

const PORT = process.env.PORT || 3000;
const FPS = 30;
const ROUND_TIME = 180;

const rooms = new Map();

const ALLOWED_ACTIONS = [
    "left", "right", "jump", "punch", "kick",
    "shield", "grapple", "finisher"
];

function makeCode() {
    let code;

    do {
        code = String(Math.floor(1000 + Math.random() * 9000));
    } while (rooms.has(code));

    return code;
}

function createPlayer(name, slot) {
    return {
        id: null,
        name: String(name || `PLAYER ${slot + 1}`).slice(0, 18),
        slot,

        x: slot === 0 ? 300 : 600,
        y: 375,
        vy: 0,

        hp: 100,
        energy: 0,

        facing: slot === 0 ? 1 : -1,
        action: "idle",

        shield: false,
        down: false,

        inputs: {},
        cooldown: 0,
        invulnerable: 0,
        actionTime: 0
    };
}

function createRoom(code, socket, name) {
    const room = {
        code,
        channel: `room:${code}`,

        players: [
            createPlayer(name, 0),
            null
        ],

        started: false,
        over: false,

        time: ROUND_TIME,
        round: 1,

        pinCount: 0,
        pinningSlot: null,
        pinTarget: null,
        pinTimer: 0,

        tick: null,
        lastSecond: Date.now()
    };

    room.players[0].id = socket.id;

    rooms.set(code, room);

    socket.join(room.channel);
    socket.data.room = code;
    socket.data.slot = 0;

    return room;
}

function roomPlayers(room) {
    return room.players.map(p => {
        if (!p) return null;

        return {
            name: p.name,
            slot: p.slot
        };
    });
}

function sendRoomUpdate(room) {
    io.to(room.channel).emit("room:update", {
        code: room.code,
        players: roomPlayers(room),
        started: room.started
    });
}

function sendGameState(room) {
    io.to(room.channel).emit("game:state", {
        code: room.code,
        players: room.players,
        round: room.round,
        time: room.time,
        pinCount: room.pinCount,
        pinningSlot: room.pinningSlot,
        pin: room.pinCount > 0,
        referee: room.pinCount > 0 ? "COUNTING" : "READY",
        champion: room.champion || "",
        over: room.over
    });
}

function startGame(room) {
    if (room.started || !room.players[0] || !room.players[1]) {
        return;
    }

    room.started = true;
    room.lastSecond = Date.now();

    io.to(room.channel).emit("entrance:start", {
        players: room.players.map(p => p.name)
    });

    io.to(room.channel).emit("game:start", {
        code: room.code,
        players: room.players.map(p => p.name)
    });

    room.tick = setInterval(() => updateGame(room), 1000 / FPS);
}

function finishGame(room, winner) {
    if (room.over) return;

    room.over = true;
    room.champion = winner === "DRAW" ? "" : winner;

    if (room.tick) {
        clearInterval(room.tick);
        room.tick = null;
    }

    io.to(room.channel).emit("game:over", {
        winner,
        champion: room.champion,
        players: room.players.map(p => p ? p.name : null)
    });

    sendGameState(room);
}

function endPin(room, result) {
    if (!room.pinTarget) return;

    io.to(room.channel).emit("pin:end", {
        result,
        count: room.pinCount
    });

    io.to(room.channel).emit("match:pin_result", {
        result,
        count: room.pinCount
    });

    room.pinCount = 0;
    room.pinningSlot = null;
    room.pinTarget = null;
    room.pinTimer = 0;

    room.players.forEach(p => {
        if (p) p.down = false;
    });
}

function beginPin(room, attackerSlot) {
    if (room.over || room.pinTarget) return;

    const attacker = room.players[attackerSlot];
    const target = room.players[1 - attackerSlot];

    if (!attacker || !target) return;

    if (target.hp > 45) {
        attacker.action = "taunt";
        return;
    }

    if (Math.abs(attacker.x - target.x) > 130) {
        return;
    }

    room.pinningSlot = attackerSlot;
    room.pinTarget = 1 - attackerSlot;
    room.pinCount = 0;
    room.pinTimer = 0;

    target.down = true;
    target.action = "down";

    attacker.action = "pin";

    io.to(room.channel).emit("pin:start", {
        attacker: attacker.name,
        target: target.name
    });

    io.to(room.channel).emit("match:pin", {
        count: 0,
        attacker: attacker.name,
        target: target.name
    });
}

function kickOut(room, slot) {
    if (!room.pinTarget || room.pinTarget !== slot) return;

    const player = room.players[slot];

    if (!player) return;

    if (Math.random() < 0.75 || player.energy >= 30) {
        player.energy = Math.max(0, player.energy - 30);

        endPin(room, "KICKOUT!");

        player.action = "idle";
        player.invulnerable = 1.2;

        io.to(room.channel).emit("pin:kickout", {
            player: player.name
        });
    }
}

function performAttack(room, attacker, action) {
    const target = room.players[1 - attacker.slot];

    if (!target || room.over || room.pinTarget) return;

    if (attacker.cooldown > 0 || attacker.down || target.down) return;

    const distance = Math.abs(attacker.x - target.x);

    const moves = {
        punch: { range: 105, damage: 7, energy: 8, delay: 0.45 },
        kick: { range: 125, damage: 11, energy: 12, delay: 0.65 },
        grapple: { range: 115, damage: 15, energy: 18, delay: 1.0 },
        finisher: { range: 155, damage: 28, energy: 0, delay: 1.6 }
    };

    const move = moves[action];
    if (!move) return;

    if (action === "finisher" && attacker.energy < 100) {
        attacker.action = "taunt";
        return;
    }

    attacker.cooldown = move.delay;
    attacker.action = action;
    attacker.actionTime = 0.35;

    if (action === "finisher") {
        attacker.energy = 0;
    }

    if (distance > move.range) return;

    if (target.shield) {
        target.energy = Math.min(100, target.energy + 5);
        attacker.energy = Math.min(100, attacker.energy + 3);
        return;
    }

    if (target.invulnerable > 0) return;

    target.hp = Math.max(0, target.hp - move.damage);

    attacker.energy = Math.min(
        100,
        attacker.energy + move.energy
    );

    target.energy = Math.min(100, target.energy + 4);

    target.invulnerable = 0.35;
    target.action = "hit";
    target.actionTime = 0.3;

    target.x += attacker.facing * 18;
    target.x = Math.max(100, Math.min(800, target.x));

    if (target.hp <= 0) {
        target.hp = 0;
        target.down = true;
        target.action = "down";
    }
}

function processInput(room, player, action, pressed) {
    if (!ALLOWED_ACTIONS.includes(action)) return;
    if (room.over || !room.started) return;

    player.inputs[action] = pressed;

    if (action === "shield") {
        player.shield = pressed;
        if (pressed) player.action = "shield";
        else if (player.action === "shield") player.action = "idle";
        return;
    }

    if (!pressed) return;

    if (room.pinTarget) {
        if (action === "jump" || action === "punch" ||
            action === "kick" || action === "grapple") {
            kickOut(room, player.slot);
        }
        return;
    }

    if (player.down) return;

    if (action === "jump" && player.y >= 374) {
        player.vy = -250;
        player.action = "jump";
        player.actionTime = 0.4;
        return;
    }

    if (["punch", "kick", "grapple", "finisher"].includes(action)) {
        performAttack(room, player, action);
    }
}

function updateGame(room) {
    if (room.over || !room.started) return;

    const dt = 1 / FPS;

    room.players.forEach(player => {
        if (!player) return;

        player.cooldown = Math.max(0, player.cooldown - dt);
        player.invulnerable = Math.max(0, player.invulnerable - dt);
        player.actionTime = Math.max(0, player.actionTime - dt);

        if (player.actionTime <= 0 && !player.down && !player.shield) {
            player.action = "idle";
        }

        if (player.down) return;

        if (player.inputs.left) {
            player.x -= 4;
            player.facing = -1;
            player.action = "walk";
        }

        if (player.inputs.right) {
            player.x += 4;
            player.facing = 1;
            player.action = "walk";
        }

        player.x = Math.max(100, Math.min(800, player.x));

        player.vy += 600 * dt;
        player.y += player.vy * dt;

        if (player.y >= 375) {
            player.y = 375;
            player.vy = 0;
        }

        player.energy = Math.min(
            100,
            player.energy + 0.025
        );
    });

    if (room.players[0] && room.players[1]) {
        const p0 = room.players[0];
        const p1 = room.players[1];

        p0.facing = p0.x <= p1.x ? 1 : -1;
        p1.facing = p1.x <= p0.x ? 1 : -1;
    }

    if (room.pinTarget !== null) {
        room.pinTimer += dt;

        if (room.pinTimer >= 1) {
            room.pinTimer = 0;
            room.pinCount++;

            io.to(room.channel).emit("referee:count", {
                count: room.pinCount
            });

            io.to(room.channel).emit("match:pin", {
                count: room.pinCount,
                attacker: room.players[room.pinningSlot]?.name,
                target: room.players[room.pinTarget]?.name
            });

            if (room.pinCount >= 3) {
                const winner = room.players[room.pinningSlot];

                endPin(room, "PIN FALL!");

                if (winner) finishGame(room, winner.name);
                return;
            }
        }
    }

    const now = Date.now();

    if (now - room.lastSecond >= 1000) {
        room.lastSecond = now;
        room.time = Math.max(0, room.time - 1);

        if (room.time <= 0) {
            const p0 = room.players[0];
            const p1 = room.players[1];

            if (p0.hp === p1.hp) {
                finishGame(room, "DRAW");
            } else {
                finishGame(room, p0.hp > p1.hp ? p0.name : p1.name);
            }

            return;
        }
    }

    sendGameState(room);
}

function removePlayer(socket, announce = true) {
    const code = socket.data.room;
    const slot = socket.data.slot;

    if (!code || slot === undefined) return;

    const room = rooms.get(code);
    if (!room) return;

    socket.leave(room.channel);

    if (room.players[slot]) {
        room.players[slot] = null;
    }

    if (announce) {
        io.to(room.channel).emit("player:left", {
            slot,
            message: "A player left the match."
        });
    }

    if (room.tick) {
        clearInterval(room.tick);
        room.tick = null;
    }

    if (room.started && !room.over) {
        finishGame(room, "DRAW");
    }

    if (!room.players[0] && !room.players[1]) {
        rooms.delete(code);
    } else {
        sendRoomUpdate(room);
    }

    socket.data.room = null;
    socket.data.slot = undefined;
}

io.on("connection", socket => {
    console.log("Connected:", socket.id);

    socket.on("room:create", (data = {}, callback) => {
        if (socket.data.room) removePlayer(socket, false);

        const code = makeCode();
        const name = String(data.name || "PLAYER 1").trim().slice(0, 18);

        const room = createRoom(code, socket, name);

        if (typeof callback === "function") {
            callback({
                ok: true,
                code,
                slot: 0
            });
        }

        sendRoomUpdate(room);
    });

    socket.on("room:join", (data = {}, callback) => {
        const code = String(data.code || "").trim();
        const name = String(data.name || "PLAYER 2").trim().slice(0, 18);
        const room = rooms.get(code);

        if (!/^\d{4}$/.test(code)) {
            if (typeof callback === "function") {
                callback({ ok: false, error: "INVALID ROOM CODE." });
            }
            return;
        }

        if (!room || room.over || room.started || room.players[1]) {
            if (typeof callback === "function") {
                callback({ ok: false, error: "ROOM NOT AVAILABLE." });
            }
            return;
        }

        if (socket.data.room) removePlayer(socket, false);

        room.players[1] = createPlayer(name, 1);
        room.players[1].id = socket.id;

        socket.join(room.channel);
        socket.data.room = code;
        socket.data.slot = 1;

        if (typeof callback === "function") {
            callback({
                ok: true,
                code,
                slot: 1
            });
        }

        sendRoomUpdate(room);
        startGame(room);
    });

    socket.on("player:input", data => {
        const code = socket.data.room;
        const slot = socket.data.slot;

        if (!code || slot === undefined) return;

        const room = rooms.get(code);
        if (!room || !room.started || room.over) return;

        const player = room.players[slot];
        if (!player || player.id !== socket.id) return;

        if (!data || typeof data.action !== "string") return;

        processInput(room, player, data.action, data.pressed === true);
    });

    socket.on("room:leave", () => {
        removePlayer(socket, true);
    });

    socket.on("disconnect", () => {
        console.log("Disconnected:", socket.id);
        removePlayer(socket, true);
    });
});

server.listen(PORT, () => {
    console.log(`TOLTU VS ROBSAN V10 running on port ${PORT}`);
});
