
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));
app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});
app.get("/health", (req, res) => res.json({ ok: true }));

const rooms = new Map();
const WIDTH = 900;
const FLOOR = 315;
const ROUND_TIME = 180;
const FPS = 30;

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
        x: slot === 0 ? 210 : 690,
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
        hitFlash: 0,
        animation: 0,
        grappleTime: 0,
        invulnerable: 0
    };
}

function publicFighter(p) {
    return {
        slot: p.slot,
        name: p.name,
        x: p.x,
        y: p.y,
        vy: p.vy,
        hp: p.hp,
        energy: p.energy,
        facing: p.facing,
        action: p.action,
        shield: p.shield,
        hitFlash: p.hitFlash,
        animation: p.animation,
        grappleTime: p.grappleTime,
        invulnerable: p.invulnerable
    };
}

function sendRoom(room) {
    io.to(room.code).emit("room:update", {
        players: room.players.map(p => p ? { name: p.name } : null)
    });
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

function damage(attacker, target, amount, knockback = 20) {
    if (target.shield || target.invulnerable > 0) return false;

    target.hp = Math.max(0, target.hp - amount);
    target.hitFlash = 12;
    target.invulnerable = 8;
    target.x += attacker.facing * knockback;
    target.action = "hit";

    attacker.energy = Math.min(100, attacker.energy + 10);
    return true;
}

function closeTo(a, b, range) {
    return Math.abs(a.x - b.x) <= range &&
        Math.abs(a.y - b.y) <= 75;
}

function attack(p, enemy, type) {
    if (p.cooldown > 0 || p.attackTime > 0) return;

    const distance = Math.abs(p.x - enemy.x);
    const inFront = (enemy.x - p.x) * p.facing > 0;

    if (type === "punch") {
        p.cooldown = 20;
        p.attackTime = 12;
        p.action = "punch";
        p.energy = Math.min(100, p.energy + 8);

        if (distance < 105 && inFront) {
            damage(p, enemy, 7, 22);
        }
    }

    if (type === "blast" && p.energy >= 15) {
        p.energy -= 15;
        p.cooldown = 35;
        p.attackTime = 18;
        p.action = "blast";

        if (distance < 420 && inFront) {
            damage(p, enemy, 12, 32);
        }
    }

    if (type === "ultimate" && p.energy >= 60) {
        p.energy -= 60;
        p.cooldown = 65;
        p.attackTime = 30;
        p.action = "ultimate";

        if (distance < 500 && inFront) {
            damage(p, enemy, 25, 55);
        }
    }
}

function grapple(p, enemy) {
    if (p.cooldown > 0 || p.attackTime > 0) return;

    p.cooldown = 55;
    p.attackTime = 28;
    p.action = "grapple";

    if (closeTo(p, enemy, 95) &&
        (enemy.x - p.x) * p.facing > 0) {
        p.grappleTime = 20;
        enemy.action = "grabbed";
        enemy.grappleTime = 20;
    }
}

function slam(p, enemy) {
    if (p.cooldown > 0 || p.attackTime > 0) return;

    p.cooldown = 75;
    p.attackTime = 35;
    p.action = "slam";

    if (closeTo(p, enemy, 110) &&
        (enemy.x - p.x) * p.facing > 0) {
        damage(p, enemy, 18, 45);
        enemy.action = "fall";
        enemy.vy = -5;
        enemy.grappleTime = 0;
    }
}

function updateRoom(room) {
    if (!room.started || room.over || !room.fighters) return;

    room.time = Math.max(0, room.time - 1 / FPS);

    const [a, b] = room.fighters;

    for (const p of room.fighters) {
        const enemy = room.fighters[1 - p.slot];
        const input = p.inputs;

        p.cooldown = Math.max(0, p.cooldown - 1);
        p.attackTime = Math.max(0, p.attackTime - 1);
        p.hitFlash = Math.max(0, p.hitFlash - 1);
        p.dashTime = Math.max(0, p.dashTime - 1);
        p.invulnerable = Math.max(0, p.invulnerable - 1);
        p.grappleTime = Math.max(0, p.grappleTime - 1);
        p.animation += 0.12;

        p.shield = !!input.shield;

        if (p.attackTime === 0 &&
            p.grappleTime === 0 &&
            !p.shield &&
            p.y >= FLOOR) {
            p.action = "idle";
        }

        if (input.left && !p.grappleTime) {
            p.x -= p.dashTime > 0 ? 12 : 4.5;
            p.facing = -1;
            if (p.y >= FLOOR && p.attackTime === 0) p.action = "walk";
        }

        if (input.right && !p.grappleTime) {
            p.x += p.dashTime > 0 ? 12 : 4.5;
            p.facing = 1;
            if (p.y >= FLOOR && p.attackTime === 0) p.action = "walk";
        }

        if (input.jump && p.y >= FLOOR && p.grappleTime === 0) {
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
                if (p.action === "jump" || p.action === "fall") {
                    p.action = "idle";
                }
            }
        }

        if (input.dash && p.dashTime === 0) {
            p.dashTime = 10;
            p.energy = Math.min(100, p.energy + 3);
            p.action = "dash";
            input.dash = false;
        }

        if (input.punch) {
            attack(p, enemy, "punch");
            input.punch = false;
        }

        if (input.blast) {
            attack(p, enemy, "blast");
            input.blast = false;
        }

        if (input.ultimate) {
            attack(p, enemy, "ultimate");
            input.ultimate = false;
        }

        if (input.grapple) {
            grapple(p, enemy);
            input.grapple = false;
        }

        if (input.slam) {
            slam(p, enemy);
            input.slam = false;
        }

        if (input.taunt) {
            if (p.cooldown === 0) {
                p.action = "taunt";
                p.attackTime = 20;
                p.cooldown = 25;
                p.energy = Math.min(100, p.energy + 5);
            }
            input.taunt = false;
        }

        p.x = Math.max(55, Math.min(WIDTH - 55, p.x));
        p.y = Math.min(FLOOR, p.y);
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

    const slot = room.players.findIndex(
        p => p && p.id === socket.id
    );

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
        room.loop = setInterval(
            () => updateRoom(room),
            1000 / FPS
        );
        sendRoom(room);
    }
}

io.on("connection", socket => {
    socket.on("room:create", (data, callback) => {
        if (socket.data.roomCode) leaveRoom(socket);

        const code = makeCode();
        const name = String(data?.name || "Player 1")
            .trim().slice(0, 18) || "Player 1";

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

        room.loop = setInterval(
            () => updateRoom(room),
            1000 / FPS
        );

        if (typeof callback === "function") {
            callback({ ok: true, code, slot: 0 });
        }

        sendRoom(room);
    });

    socket.on("room:join", (data, callback) => {
        if (socket.data.roomCode) leaveRoom(socket);

        const code = String(data?.code || "").replace(/\D/g, "");
        const room = rooms.get(code);

        if (!/^\d{4}$/.test(code) || !room) {
            if (typeof callback === "function") {
                callback({
                    ok: false,
                    error: "Room not found. Check the 4-digit code."
                });
            }
            return;
        }

        if (room.players[1]) {
            if (typeof callback === "function") {
                callback({
                    ok: false,
                    error: "This room is full."
                });
            }
            return;
        }

        const name = String(data?.name || "Player 2")
            .trim().slice(0, 18) || "Player 2";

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

        const slot = room.players.findIndex(
            p => p && p.id === socket.id
        );

        if (slot === -1 || !room.fighters) return;

        const allowed = [
            "left", "right", "jump", "punch",
            "blast", "shield", "dash", "ultimate",
            "grapple", "slam", "taunt"
        ];

        if (!allowed.includes(data?.action)) return;

        room.fighters[slot].inputs[data.action] =
            !!data.pressed;
    });

    socket.on("room:leave", () => leaveRoom(socket));
    socket.on("disconnect", () => leaveRoom(socket));
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
    console.log("TOLTU VS ROBSAN WRESTLING ARENA running on port " + PORT);
});
