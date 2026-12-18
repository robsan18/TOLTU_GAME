
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" }
});

app.use(express.static(__dirname));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (req, res) => {
    res.json({ ok: true, version: "V9" });
});

const rooms = new Map();

const WIDTH = 900;
const FLOOR = 375;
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
        vx: 0,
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
        invulnerable: 0,
        downTime: 0,
        ropeTime: 0
    };
}

function publicFighter(p) {
    return {
        slot: p.slot,
        name: p.name,
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        hp: p.hp,
        energy: p.energy,
        facing: p.facing,
        action: p.action,
        shield: p.shield,
        hitFlash: p.hitFlash,
        animation: p.animation,
        grappleTime: p.grappleTime,
        invulnerable: p.invulnerable,
        downTime: p.downTime,
        ropeTime: p.ropeTime
    };
}

function sendRoom(room) {
    io.to(room.code).emit("room:update", {
        players: room.players.map(p =>
            p ? { name: p.name } : null
        )
    });
}

function sendState(room) {
    if (!room.fighters) return;

    io.to(room.code).emit("game:state", {
        players: room.fighters.map(publicFighter),
        time: room.time,
        round: room.round,
        over: room.over,
        pinCount: room.pin ? room.pin.count : 0,
        pinningSlot: room.pin ? room.pin.attackerSlot : null,
        pin: room.pin ? {
            attackerSlot: room.pin.attackerSlot,
            targetSlot: room.pin.targetSlot,
            count: room.pin.count
        } : null,
        referee: {
            action: room.pin ? "COUNTING" : "READY",
            count: room.pin ? room.pin.count : 0
        },
        champion: room.champion
    });
}

function startGame(room) {
    if (
        room.started ||
        !room.players[0] ||
        !room.players[1]
    ) return;

    room.started = true;
    room.time = ROUND_TIME;
    room.round = 1;
    room.over = false;
    room.pin = null;
    room.champion = null;

    room.fighters = [
        makeFighter(0, room.players[0].name),
        makeFighter(1, room.players[1].name)
    ];

    io.to(room.code).emit("game:start", {
        round: room.round,
        time: room.time
    });

    io.to(room.code).emit("entrance:start", {
        players: room.fighters.map(p => p.name)
    });

    sendState(room);
}

function finishMatch(room, winner, reason) {
    if (room.over) return;

    room.over = true;
    room.pin = null;
    room.champion = winner === "DRAW" ? null : winner;

    io.to(room.code).emit("game:over", {
        winner,
        reason,
        champion: room.champion
    });

    io.to(room.code).emit("pin:end", {
        reason: "match",
        winner
    });

    sendState(room);
}

function damage(attacker, target, amount, knockback = 20) {
    if (
        target.shield ||
        target.invulnerable > 0 ||
        target.downTime > 0
    ) return false;

    target.hp = Math.max(0, target.hp - amount);
    target.hitFlash = 12;
    target.invulnerable = 8;
    target.x += attacker.facing * knockback;
    target.action = "hit";

    attacker.energy = Math.min(100, attacker.energy + 10);

    return true;
}

function closeTo(a, b, range) {
    return (
        Math.abs(a.x - b.x) <= range &&
        Math.abs(a.y - b.y) <= 75
    );
}

function attack(p, enemy, type) {
    if (
        p.cooldown > 0 ||
        p.attackTime > 0 ||
        p.downTime > 0 ||
        p.grappleTime > 0
    ) return;

    const distance = Math.abs(p.x - enemy.x);
    const inFront = (enemy.x - p.x) * p.facing > 0;

    const moves = {
        punch: {
            cost: 0,
            cooldown: 20,
            duration: 12,
            range: 105,
            damage: 7,
            knockback: 22
        },
        kick: {
            cost: 0,
            cooldown: 25,
            duration: 15,
            range: 125,
            damage: 9,
            knockback: 26
        },
        elbow: {
            cost: 0,
            cooldown: 28,
            duration: 16,
            range: 115,
            damage: 10,
            knockback: 28
        },
        clothesline: {
            cost: 5,
            cooldown: 40,
            duration: 22,
            range: 145,
            damage: 13,
            knockback: 35
        },
        dropkick: {
            cost: 10,
            cooldown: 45,
            duration: 25,
            range: 160,
            damage: 14,
            knockback: 38
        },
        blast: {
            cost: 15,
            cooldown: 35,
            duration: 18,
            range: 420,
            damage: 12,
            knockback: 32
        },
        ultimate: {
            cost: 60,
            cooldown: 65,
            duration: 30,
            range: 500,
            damage: 25,
            knockback: 55
        },
        finisher: {
            cost: 75,
            cooldown: 90,
            duration: 40,
            range: 125,
            damage: 32,
            knockback: 50
        }
    };

    const move = moves[type];
    if (!move || p.energy < move.cost) return;

    p.energy -= move.cost;
    p.cooldown = move.cooldown;
    p.attackTime = move.duration;
    p.action = type;

    if (distance <= move.range && inFront) {
        const hit = damage(
            p,
            enemy,
            move.damage,
            move.knockback
        );

        if (
            hit &&
            ["dropkick", "finisher", "clothesline"].includes(type)
        ) {
            enemy.action = "fall";
            enemy.vy = -7;
            enemy.downTime = type === "finisher" ? 150 : 90;
        }
    }

    if (type === "punch" || type === "kick" || type === "elbow") {
        p.energy = Math.min(100, p.energy + 8);
    }
}

function grapple(p, enemy) {
    if (
        p.cooldown > 0 ||
        p.attackTime > 0 ||
        p.downTime > 0
    ) return;

    p.cooldown = 55;
    p.attackTime = 28;
    p.action = "grapple";

    if (
        closeTo(p, enemy, 95) &&
        (enemy.x - p.x) * p.facing > 0 &&
        enemy.downTime === 0
    ) {
        p.grappleTime = 20;
        enemy.action = "grabbed";
        enemy.grappleTime = 20;
    }
}

function slam(p, enemy, type = "slam") {
    if (
        p.cooldown > 0 ||
        p.attackTime > 0 ||
        p.downTime > 0
    ) return;

    p.cooldown = type === "suplex" ? 85 : 75;
    p.attackTime = type === "suplex" ? 40 : 35;
    p.action = type;

    if (
        closeTo(p, enemy, 110) &&
        (enemy.x - p.x) * p.facing > 0 &&
        enemy.downTime === 0
    ) {
        const amount = type === "suplex" ? 24 : 18;

        const hit = damage(p, enemy, amount, 45);

        if (hit) {
            enemy.action = "fall";
            enemy.vy = -7;
            enemy.downTime = type === "suplex" ? 130 : 100;
            enemy.grappleTime = 0;
        }
    }
}

/* PIN SYSTEM */

function startPin(room, p, enemy) {
    if (
        room.pin ||
        p.cooldown > 0 ||
        p.downTime > 0
    ) return;

    if (
        enemy.downTime <= 0 ||
        enemy.y < FLOOR - 5 ||
        !closeTo(p, enemy, 100)
    ) return;

    room.pin = {
        attackerSlot: p.slot,
        targetSlot: enemy.slot,
        count: 0,
        timer: 0,
        kickoutAttempts: 0
    };

    p.action = "pin";
    p.attackTime = 110;
    p.cooldown = 110;

    io.to(room.code).emit("pin:start", {
        attacker: p.name,
        defender: enemy.name,
        count: 0
    });

    io.to(room.code).emit("match:pin", {
        attacker: p.name,
        target: enemy.name,
        count: 0
    });
}

function tryKickout(room, p) {
    if (!room.pin || room.pin.targetSlot !== p.slot) return;

    const attacker = room.fighters[room.pin.attackerSlot];

    if (!attacker) return;

    room.pin.kickoutAttempts++;

    // Each kick-out press has a fair chance of escaping.
    const success = Math.random() < 0.45;

    if (success) {
        attacker.action = "idle";
        attacker.attackTime = 0;

        p.action = "fall";
        p.downTime = 35;

        room.pin = null;

        io.to(room.code).emit("pin:end", {
            reason: "escape"
        });

        io.to(room.code).emit("match:pin_result", {
            result: "KICK OUT!",
            winner: null
        });

        return;
    }

    io.to(room.code).emit("pin:kickout", {
        player: p.name,
        success: false
    });
}

function runRopes(p) {
    if (
        p.cooldown > 0 ||
        p.downTime > 0 ||
        p.ropeTime > 0
    ) return;

    const nearLeft = p.x < 150;
    const nearRight = p.x > WIDTH - 150;

    if (!nearLeft && !nearRight) return;

    p.ropeTime = 35;
    p.cooldown = 40;
    p.action = "ropeBounce";
    p.vx = nearLeft ? 15 : -15;
    p.facing = nearLeft ? 1 : -1;
}

/* REFEREE */

function updatePin(room) {
    if (!room.pin) return;

    const pin = room.pin;

    const attacker = room.fighters[pin.attackerSlot];
    const target = room.fighters[pin.targetSlot];

    if (
        !attacker ||
        !target ||
        target.downTime <= 0 ||
        target.hp <= 0
    ) {
        room.pin = null;

        io.to(room.code).emit("pin:end", {
            reason: "escape"
        });

        return;
    }

    pin.timer++;

    if (pin.timer >= FPS) {
        pin.timer = 0;
        pin.count++;

        io.to(room.code).emit("referee:count", {
            count: pin.count,
            attacker: attacker.name,
            defender: target.name
        });

        io.to(room.code).emit("match:pin", {
            attacker: attacker.name,
            target: target.name,
            count: pin.count
        });

        if (pin.count >= 3) {
            finishMatch(room, attacker.name, "pin");
        }
    }
}

/* MAIN GAME LOOP */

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
        p.ropeTime = Math.max(0, p.ropeTime - 1);

        p.animation += 0.12;

        if (p.downTime > 0) {
            p.downTime--;

            if (p.downTime === 0) {
                p.action = "idle";
                p.vy = 0;
                p.y = FLOOR;
            }
        }

        p.shield = !!input.shield;

        if (
            p.attackTime === 0 &&
            p.grappleTime === 0 &&
            p.downTime === 0 &&
            !p.shield &&
            p.ropeTime === 0 &&
            p.y >= FLOOR
        ) {
            p.action = "idle";
        }

        if (p.downTime === 0 && !room.pin) {
            if (input.left) {
                p.x -= p.dashTime > 0 ? 12 : 4.5;
                p.facing = -1;

                if (p.y >= FLOOR && p.attackTime === 0) {
                    p.action = "walk";
                }
            }

            if (input.right) {
                p.x += p.dashTime > 0 ? 12 : 4.5;
                p.facing = 1;

                if (p.y >= FLOOR && p.attackTime === 0) {
                    p.action = "walk";
                }
            }
        }

        if (
            input.jump &&
            p.y >= FLOOR &&
            p.grappleTime === 0 &&
            p.downTime === 0 &&
            !room.pin
        ) {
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
                    if (p.downTime === 0) {
                        p.action = "idle";
                    }
                }
            }
        }

        if (p.ropeTime > 0) {
            p.x += p.vx;
            p.vx *= 0.94;

            if (p.ropeTime === 1) {
                p.vx = 0;
                p.action = "idle";
            }
        }

        if (
            input.dash &&
            p.dashTime === 0 &&
            p.downTime === 0
        ) {
            p.dashTime = 10;
            p.energy = Math.min(100, p.energy + 3);
            p.action = "dash";
            input.dash = false;
        }

        const actionMoves = [
            "punch",
            "kick",
            "elbow",
            "clothesline",
            "dropkick",
            "blast",
            "ultimate",
            "finisher"
        ];

        for (const move of actionMoves) {
            if (input[move]) {
                attack(p, enemy, move);
                input[move] = false;
            }
        }

        if (input.grapple) {
            grapple(p, enemy);
            input.grapple = false;
        }

        if (input.slam) {
            slam(p, enemy, "slam");
            input.slam = false;
        }

        if (input.suplex) {
            slam(p, enemy, "suplex");
            input.suplex = false;
        }

        if (input.rope) {
            runRopes(p);
            input.rope = false;
        }

        if (input.pin) {
            startPin(room, p, enemy);
            input.pin = false;
        }

        if (input.kickout) {
            tryKickout(room, p);
            input.kickout = false;
        }

        if (input.taunt) {
            if (
                p.cooldown === 0 &&
                p.downTime === 0
            ) {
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

    updatePin(room);

    if (
        !room.over &&
        (a.hp <= 0 || b.hp <= 0 || room.time <= 0)
    ) {
        let winner = "DRAW";

        if (a.hp > b.hp) winner = a.name;
        if (b.hp > a.hp) winner = b.name;

        finishMatch(room, winner, "knockout");
    }

    sendState(room);
}

/* ROOM MANAGEMENT */

function leaveRoom(socket) {
    const code = socket.data.roomCode;

    if (!code) return;

    const room = rooms.get(code);
    socket.data.roomCode = null;

    if (!room) return;

    const slot = room.players.findIndex(
        p => p && p.id === socket.id
    );

    if (slot !== -1) {
        room.players[slot] = null;
    }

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
        room.pin = null;
        room.champion = null;

        room.loop = setInterval(
            () => updateRoom(room),
            1000 / FPS
        );

        sendRoom(room);
    }
}

/* SOCKET EVENTS */

io.on("connection", socket => {

    socket.on("room:create", (data, callback) => {
        if (socket.data.roomCode) {
            leaveRoom(socket);
        }

        const code = makeCode();

        const name = String(data?.name || "Player 1")
            .trim()
            .slice(0, 18) || "Player 1";

        const room = {
            code,
            players: [
                { id: socket.id, name },
                null
            ],
            fighters: null,
            started: false,
            over: false,
            time: ROUND_TIME,
            round: 1,
            pin: null,
            champion: null,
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
            callback({
                ok: true,
                code,
                slot: 0
            });
        }

        sendRoom(room);
    });

    socket.on("room:join", (data, callback) => {
        if (socket.data.roomCode) {
            leaveRoom(socket);
        }

        const code = String(data?.code || "")
            .replace(/\D/g, "");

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
            .trim()
            .slice(0, 18) || "Player 2";

        room.players[1] = {
            id: socket.id,
            name
        };

        socket.join(code);
        socket.data.roomCode = code;

        if (typeof callback === "function") {
            callback({
                ok: true,
                code,
                slot: 1
            });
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
            "left",
            "right",
            "jump",
            "punch",
            "kick",
            "elbow",
            "clothesline",
            "dropkick",
            "blast",
            "shield",
            "dash",
            "ultimate",
            "finisher",
            "grapple",
            "slam",
            "suplex",
            "taunt",
            "rope",
            "pin",
            "kickout"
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
    console.log(
        "TOLTU VS ROBSAN V9 WRESTLING ARENA running on port " + PORT
    );
});
