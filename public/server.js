const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// ── GAME STATE ──
const rooms = {};

function randInt(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }

function genQuestion() {
  const roll = Math.random();
  let expr, answer, diff;

  if (roll < 0.3) {
    diff = 'easy';
    const ops = ['+', '-', '×'];
    const op = ops[randInt(0, 2)];
    let a, b;
    if (op === '+') { a = randInt(2, 50); b = randInt(2, 50); answer = a + b; }
    else if (op === '-') { a = randInt(10, 99); b = randInt(1, a); answer = a - b; }
    else { a = randInt(2, 12); b = randInt(2, 12); answer = a * b; }
    expr = `${a} ${op} ${b}`;
  } else if (roll < 0.65) {
    diff = 'medium';
    const ops = ['+', '-', '×'];
    const op = ops[randInt(0, 2)];
    let a, b;
    if (op === '+') { a = randInt(20, 150); b = randInt(20, 150); answer = a + b; }
    else if (op === '-') { a = randInt(50, 200); b = randInt(10, 50); answer = a - b; }
    else { a = randInt(6, 25); b = randInt(6, 15); answer = a * b; }
    expr = `${a} ${op} ${b}`;
  } else if (roll < 0.88) {
    diff = 'hard';
    const ops = ['+', '-', '×'];
    const op = ops[randInt(0, 2)];
    let a, b;
    if (op === '+') { a = randInt(100, 999); b = randInt(100, 999); answer = a + b; }
    else if (op === '-') { a = randInt(200, 999); b = randInt(100, 199); answer = a - b; }
    else { a = randInt(11, 50); b = randInt(11, 20); answer = a * b; }
    expr = `${a} ${op} ${b}`;
  } else {
    diff = 'insane';
    const a = randInt(12, 50), b = randInt(3, 12), c = randInt(2, 9);
    const type = randInt(0, 1);
    if (type === 0) { answer = a * b + c; expr = `${a}×${b} + ${c}`; }
    else { answer = (a + b) * c; expr = `(${a}+${b})×${c}`; }
  }

  const opts = new Set([answer]);
  let tries = 0;
  while (opts.size < 4 && tries < 100) {
    tries++;
    const spread = Math.max(5, Math.round(Math.abs(answer) * 0.2));
    let w = answer + randInt(-spread, spread);
    if (w !== answer && w > 0) opts.add(w);
  }
  const options = [...opts].sort(() => Math.random() - 0.5);
  return { expr, answer, options, diff };
}

function buildQuestions(n = 5) {
  const qs = [];
  for (let i = 0; i < n; i++) qs.push(genQuestion());
  return qs;
}

function genRoomId() {
  let id;
  do { id = String(randInt(10000, 99999)); } while (rooms[id]);
  return id;
}

function getRoomSummary(room) {
  return {
    id: room.id,
    players: Object.values(room.players).map(p => ({
      id: p.id, name: p.name, score: p.score, done: p.done
    })),
    status: room.status,
    currentQ: room.currentQ,
    totalQ: room.totalQ
  };
}

// ── SOCKET EVENTS ──
io.on('connection', (socket) => {

  // Create private room
  socket.on('create_private', ({ name }) => {
    const roomId = genRoomId();
    rooms[roomId] = {
      id: roomId,
      type: 'private',
      status: 'waiting',
      players: {},
      questions: [],
      currentQ: 0,
      totalQ: 5,
      answeredCount: 0
    };
    joinRoom(socket, roomId, name);
  });

  // Create/join random room
  socket.on('join_random', ({ name }) => {
    // find an open random room
    let target = null;
    for (const r of Object.values(rooms)) {
      if (r.type === 'random' && r.status === 'waiting' && Object.keys(r.players).length < 6) {
        target = r;
        break;
      }
    }
    if (!target) {
      const roomId = genRoomId();
      rooms[roomId] = {
        id: roomId, type: 'random', status: 'waiting',
        players: {}, questions: [], currentQ: 0, totalQ: 5, answeredCount: 0
      };
      target = rooms[roomId];
    }
    joinRoom(socket, target.id, name);
  });

  // Join by code
  socket.on('join_room', ({ roomId, name }) => {
    const room = rooms[roomId];
    if (!room) { socket.emit('error', 'Room not found'); return; }
    if (room.status !== 'waiting') { socket.emit('error', 'Game already started'); return; }
    if (Object.keys(room.players).length >= 6) { socket.emit('error', 'Room is full'); return; }
    joinRoom(socket, roomId, name);
  });

  // Start game (host only)
  socket.on('start_game', ({ roomId }) => {
    const room = rooms[roomId];
    if (!room) return;
    if (Object.keys(room.players).length < 1) return;
    room.status = 'playing';
    room.questions = buildQuestions(room.totalQ);
    room.currentQ = 0;
    room.answeredCount = 0;
    Object.values(room.players).forEach(p => {
      p.score = 0; p.done = false; p.streak = 0;
    });
    io.to(roomId).emit('game_start', {
      questions: room.questions,
      players: getRoomSummary(room).players
    });
  });

  // Answer submitted
  socket.on('submit_answer', ({ roomId, qIndex, answer, timeMs }) => {
    const room = rooms[roomId];
    if (!room || room.status !== 'playing') return;
    const player = room.players[socket.id];
    if (!player) return;
    const q = room.questions[qIndex];
    if (!q) return;

    const correct = answer === q.answer;
    if (correct) {
      player.streak = (player.streak || 0) + 1;
      const bonus = player.streak >= 3 ? 2 : 1;
      player.score += bonus;
    } else {
      player.streak = 0;
    }

    // broadcast result to room
    io.to(roomId).emit('answer_result', {
      playerId: socket.id,
      playerName: player.name,
      correct,
      score: player.score,
      streak: player.streak,
      qIndex
    });

    // check if all done with this question (first correct = advance)
    if (correct) {
      room.answeredCount++;
      if (room.answeredCount >= Object.keys(room.players).length || room.answeredCount === 1) {
        // advance after short delay — let all clients show result
        const nextQ = qIndex + 1;
        if (nextQ >= room.totalQ) {
          // game over
          setTimeout(() => {
            room.status = 'finished';
            const standings = Object.values(room.players)
              .map(p => ({ id: p.id, name: p.name, score: p.score }))
              .sort((a, b) => b.score - a.score);
            io.to(roomId).emit('game_over', { standings });
          }, 1200);
        } else {
          room.currentQ = nextQ;
          room.answeredCount = 0;
          setTimeout(() => {
            io.to(roomId).emit('next_question', { qIndex: nextQ });
          }, 1200);
        }
      }
    }
  });

  // Disconnect
  socket.on('disconnect', () => {
    for (const room of Object.values(rooms)) {
      if (room.players[socket.id]) {
        const name = room.players[socket.id].name;
        delete room.players[socket.id];
        io.to(room.id).emit('player_left', {
          playerId: socket.id, name,
          players: getRoomSummary(room).players
        });
        // cleanup empty rooms
        if (Object.keys(room.players).length === 0) {
          delete rooms[room.id];
        }
      }
    }
  });
});

function joinRoom(socket, roomId, name) {
  const room = rooms[roomId];
  room.players[socket.id] = {
    id: socket.id,
    name: name || 'Player',
    score: 0,
    done: false,
    streak: 0
  };
  socket.join(roomId);
  socket.emit('joined_room', { roomId, playerId: socket.id, room: getRoomSummary(room) });
  io.to(roomId).emit('room_update', getRoomSummary(room));
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Math Rush server running on port ${PORT}`));
