const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
  },
});

const PORT = process.env.PORT || 3000;
const ROOM_CODE_LENGTH = 4;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PROMPT_REVEAL_MS = 3500;
const DEFAULT_MATCH_TIMER = 60;
const DEFAULT_SUBMISSION_TIMER = 0;
const MAX_NAME_LENGTH = 20;
const MAX_PROMPT_LENGTH = 180;
const MAX_ANSWER_LENGTH = 180;

app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Map();
const socketToPlayer = new Map();

function randomId(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

function sanitizeText(value, maxLength) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function sanitizeName(value) {
  return sanitizeText(value, MAX_NAME_LENGTH);
}

function generateRoomCode() {
  let code = '';
  do {
    code = Array.from({ length: ROOM_CODE_LENGTH }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function getRoom(code) {
  return rooms.get(String(code || '').toUpperCase());
}

function isBetweenRounds(room) {
  return room.phase === 'lobby' || room.phase === 'results';
}

function canJoinRoom(room) {
  return isBetweenRounds(room);
}

function getVisiblePlayers(room) {
  return room.players.filter((player) => !player.removed);
}

function getActivePlayers(room) {
  return room.players.filter((player) => !player.removed && !player.kicked);
}

function findPlayerBySocket(socketId) {
  const ref = socketToPlayer.get(socketId);
  if (!ref) return null;
  const room = rooms.get(ref.roomCode);
  if (!room) return null;
  const player = room.players.find((entry) => entry.id === ref.playerId);
  if (!player) return null;
  return { room, player };
}

function ensureRoomTimerBag(room) {
  if (!room.timers) {
    room.timers = {
      phaseTimeout: null,
    };
  }
}

function clearRoomTimeout(room) {
  ensureRoomTimerBag(room);
  if (room.timers.phaseTimeout) {
    clearTimeout(room.timers.phaseTimeout);
    room.timers.phaseTimeout = null;
  }
}

function setRoomTimeout(room, ms, callback) {
  clearRoomTimeout(room);
  ensureRoomTimerBag(room);
  room.timers.phaseTimeout = setTimeout(() => {
    room.timers.phaseTimeout = null;
    callback();
  }, ms);
}

function cleanRemovedPlayers(room) {
  room.players = room.players.filter((player) => !player.removed);
}

function assignNewHostIfNeeded(room) {
  const visiblePlayers = getVisiblePlayers(room);
  if (visiblePlayers.length === 0) {
    return;
  }
  const currentHost = visiblePlayers.find((player) => player.id === room.hostId);
  if (currentHost) {
    return;
  }
  const nextHost = visiblePlayers[0];
  room.hostId = nextHost.id;
}

function deleteRoomIfEmpty(room) {
  const visiblePlayers = getVisiblePlayers(room);
  if (visiblePlayers.length === 0) {
    clearRoomTimeout(room);
    rooms.delete(room.code);
  }
}

function makeRoundState(room) {
  return room.roundState || {
    promptId: null,
    promptText: '',
    answers: [],
    uniqueAnswers: [],
    guessesByPlayer: {},
    roundScores: {},
  };
}

function groupedAnswers(rawAnswers) {
  const map = new Map();

  for (const answer of rawAnswers) {
    const key = answer.text.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        id: randomId('answer'),
        text: answer.text,
        authors: [],
      });
    }
    map.get(key).authors.push(answer.playerId);
  }

  return Array.from(map.values())
    .map((entry) => ({
      id: entry.id,
      text: entry.text,
      authorIds: entry.authors,
      count: entry.authors.length,
    }))
    .sort(() => Math.random() - 0.5);
}

function buildPlayerView(room, viewerId) {
  const round = makeRoundState(room);
  const visiblePlayers = getVisiblePlayers(room).map((player) => ({
    id: player.id,
    name: player.name,
    score: player.score,
    isHost: room.hostId === player.id,
    connected: player.connected,
    kicked: !!player.kicked,
    removed: !!player.removed,
  }));

  const ownGuesses = round.guessesByPlayer[viewerId] || {};
  const answerStatus = room.phase === 'answering' || room.phase === 'matching' || room.phase === 'results'
    ? visiblePlayers
        .filter((player) => !player.removed && !player.kicked)
        .map((player) => ({
          playerId: player.id,
          name: player.name,
          answered: round.answers.some((answer) => answer.playerId === player.id),
        }))
    : [];

  const promptsAvailable = room.promptPool.length;

  return {
    roomCode: room.code,
    phase: room.phase,
    roundNumber: room.roundNumber,
    hostId: room.hostId,
    selfId: viewerId,
    players: visiblePlayers,
    promptsAvailable,
    settings: room.settings,
    phaseEndsAt: room.phaseEndsAt,
    canJoin: canJoinRoom(room),
    status: room.statusMessage,
    round: {
      promptText: round.promptText,
      ownAnswerText: (round.answers.find((answer) => answer.playerId === viewerId) || {}).text || '',
      answersVisible: room.phase === 'matching' || room.phase === 'results',
      uniqueAnswers: (room.phase === 'matching' || room.phase === 'results')
        ? round.uniqueAnswers.map((answer) => ({
            id: answer.id,
            text: answer.text,
            count: answer.count,
          }))
        : [],
      ownGuesses,
      answerStatus,
      results:
        room.phase === 'results'
          ? round.uniqueAnswers.map((answer) => {
              const authorNames = answer.authorIds
                .map((authorId) => room.players.find((player) => player.id === authorId))
                .filter(Boolean)
                .map((player) => player.name);
              return {
                id: answer.id,
                text: answer.text,
                count: answer.count,
                authorNames,
              };
            })
          : [],
      roundScores:
        room.phase === 'results'
          ? Object.entries(round.roundScores).map(([playerId, gained]) => {
              const player = room.players.find((entry) => entry.id === playerId);
              return {
                playerId,
                name: player ? player.name : 'Unknown',
                gained,
              };
            })
          : [],
    },
  };
}

function broadcastRoom(room) {
  for (const player of getVisiblePlayers(room)) {
    if (!player.socketId) continue;
    io.to(player.socketId).emit('room:update', buildPlayerView(room, player.id));
  }
}

function setRoomPhase(room, phase, statusMessage = '') {
  room.phase = phase;
  room.statusMessage = statusMessage;
  room.phaseEndsAt = null;
  broadcastRoom(room);
}

function startSubmissionPhase(room) {
  clearRoomTimeout(room);
  room.roundNumber += 1;
  room.roundState = {
    promptId: null,
    promptText: '',
    answers: [],
    uniqueAnswers: [],
    guessesByPlayer: {},
    roundScores: {},
  };
  cleanRemovedPlayers(room);
  assignNewHostIfNeeded(room);
  room.phase = 'submission';
  room.statusMessage = 'Submit prompts. Add as many as you want.';

  if (room.settings.submissionTimerSec > 0) {
    room.phaseEndsAt = Date.now() + room.settings.submissionTimerSec * 1000;
    setRoomTimeout(room, room.settings.submissionTimerSec * 1000, () => {
      tryEndSubmission(room, true);
    });
  } else {
    room.phaseEndsAt = null;
  }

  broadcastRoom(room);
}

function chooseRandomPrompt(room) {
  if (!room.promptPool.length) return null;
  const index = Math.floor(Math.random() * room.promptPool.length);
  return room.promptPool.splice(index, 1)[0];
}

function tryEndSubmission(room, fromTimer = false) {
  if (room.phase !== 'submission') return;

  const prompt = chooseRandomPrompt(room);
  if (!prompt) {
    room.statusMessage = 'No unused prompts available. Add at least one prompt.';
    room.phaseEndsAt = null;
    clearRoomTimeout(room);
    broadcastRoom(room);
    return;
  }

  room.roundState.promptId = prompt.id;
  room.roundState.promptText = prompt.text;
  room.phase = 'promptReveal';
  room.statusMessage = fromTimer ? 'Submission ended. Prompt selected.' : 'Prompt selected.';
  room.phaseEndsAt = Date.now() + PROMPT_REVEAL_MS;
  broadcastRoom(room);

  setRoomTimeout(room, PROMPT_REVEAL_MS, () => {
    if (room.phase !== 'promptReveal') return;
    room.phase = 'answering';
    room.phaseEndsAt = null;
    room.statusMessage = 'Write one answer to the prompt.';
    broadcastRoom(room);
  });
}

function lockAnswers(room) {
  if (room.phase !== 'answering') return;
  clearRoomTimeout(room);

  const activePlayers = getActivePlayers(room);
  const answers = room.roundState.answers.filter((answer) =>
    activePlayers.some((player) => player.id === answer.playerId)
  );

  if (!answers.length) {
    room.statusMessage = 'No answers submitted yet.';
    broadcastRoom(room);
    return;
  }

  room.roundState.answers = answers;
  room.roundState.uniqueAnswers = groupedAnswers(answers);
  room.roundState.guessesByPlayer = {};
  room.phase = 'matching';
  room.statusMessage = 'Matching is live. Assign each answer to players.';
  room.phaseEndsAt = Date.now() + room.settings.matchTimerSec * 1000;
  broadcastRoom(room);

  setRoomTimeout(room, room.settings.matchTimerSec * 1000, () => {
    revealScores(room);
  });
}

function normalizeGuessSubmission(room, playerId, incoming) {
  const round = room.roundState;
  const selfId = playerId;
  const allPlayerIds = room.roundState.answers
    .map((answer) => answer.playerId)
    .filter((id, index, arr) => arr.indexOf(id) === index);

  const used = new Set();
  const normalized = {};

  for (const answer of round.uniqueAnswers) {
    const submittedIds = Array.isArray(incoming?.[answer.id]) ? incoming[answer.id] : [];
    const choices = [];

    for (const rawId of submittedIds) {
      const candidateId = String(rawId || '');
      if (!candidateId) continue;
      if (candidateId === selfId) continue;
      if (!allPlayerIds.includes(candidateId)) continue;
      if (used.has(candidateId)) continue;
      choices.push(candidateId);
      used.add(candidateId);
      if (choices.length >= answer.count) break;
    }

    normalized[answer.id] = choices;
  }

  return normalized;
}

function scoreGuess(authorIds, guessedIds) {
  const authorSet = new Set(authorIds);
  let score = 0;
  for (const guessedId of guessedIds) {
    if (authorSet.has(guessedId)) {
      score += 1;
    }
  }
  return score;
}

function revealScores(room) {
  if (room.phase !== 'matching') return;
  clearRoomTimeout(room);

  const roundScores = {};

  for (const player of getVisiblePlayers(room)) {
    const guesses = room.roundState.guessesByPlayer[player.id] || {};
    let gained = 0;

    for (const answer of room.roundState.uniqueAnswers) {
      const guessedIds = Array.isArray(guesses[answer.id]) ? guesses[answer.id] : [];
      gained += scoreGuess(answer.authorIds, guessedIds);
    }

    player.score += gained;
    roundScores[player.id] = gained;
  }

  room.roundState.roundScores = roundScores;
  room.phase = 'results';
  room.phaseEndsAt = null;
  room.statusMessage = 'Results are in.';

  for (const player of room.players) {
    if (player.removedAfterRound) {
      player.removed = true;
      player.kicked = true;
      player.connected = false;
      player.socketId = null;
    }
  }

  broadcastRoom(room);
  cleanRemovedPlayers(room);
  assignNewHostIfNeeded(room);
  broadcastRoom(room);
  deleteRoomIfEmpty(room);
}

function requirePlayer(socket, handler) {
  const found = findPlayerBySocket(socket.id);
  if (!found) {
    socket.emit('app:error', 'You are not in a room.');
    return;
  }
  handler(found.room, found.player);
}

function isHost(room, playerId) {
  return room.hostId === playerId;
}

io.on('connection', (socket) => {
  socket.on('room:create', ({ name, sessionKey }) => {
    const cleanName = sanitizeName(name);
    const cleanSessionKey = sanitizeText(sessionKey, 80) || randomId('session');

    if (!cleanName) {
      socket.emit('app:error', 'Enter a name first.');
      return;
    }

    const code = generateRoomCode();
    const playerId = randomId('player');

    const room = {
      code,
      hostId: playerId,
      phase: 'lobby',
      roundNumber: 0,
      promptPool: [],
      players: [
        {
          id: playerId,
          name: cleanName,
          score: 0,
          socketId: socket.id,
          sessionKey: cleanSessionKey,
          connected: true,
          kicked: false,
          removed: false,
          removedAfterRound: false,
        },
      ],
      settings: {
        matchTimerSec: DEFAULT_MATCH_TIMER,
        submissionTimerSec: DEFAULT_SUBMISSION_TIMER,
      },
      roundState: {
        promptId: null,
        promptText: '',
        answers: [],
        uniqueAnswers: [],
        guessesByPlayer: {},
        roundScores: {},
      },
      statusMessage: 'Waiting for players.',
      phaseEndsAt: null,
      timers: {
        phaseTimeout: null,
      },
    };

    rooms.set(code, room);
    socketToPlayer.set(socket.id, { roomCode: code, playerId });
    socket.join(code);
    socket.emit('room:joined', { roomCode: code, playerId, sessionKey: cleanSessionKey });
    broadcastRoom(room);
  });

  socket.on('room:join', ({ roomCode, name, sessionKey }) => {
    const room = getRoom(roomCode);
    const cleanName = sanitizeName(name);
    const cleanSessionKey = sanitizeText(sessionKey, 80) || randomId('session');

    if (!room) {
      socket.emit('app:error', 'Room not found.');
      return;
    }

    const reconnectingPlayer = room.players.find(
      (player) => player.sessionKey === cleanSessionKey && !player.removed
    );

    if (reconnectingPlayer) {
      reconnectingPlayer.socketId = socket.id;
      reconnectingPlayer.connected = true;
      reconnectingPlayer.kicked = false;
      reconnectingPlayer.removedAfterRound = false;
      socketToPlayer.set(socket.id, { roomCode: room.code, playerId: reconnectingPlayer.id });
      socket.join(room.code);
      socket.emit('room:joined', { roomCode: room.code, playerId: reconnectingPlayer.id, sessionKey: cleanSessionKey });
      broadcastRoom(room);
      return;
    }

    if (!cleanName) {
      socket.emit('app:error', 'Enter a name first.');
      return;
    }

    if (!canJoinRoom(room)) {
      socket.emit('app:error', 'You can only join between rounds.');
      return;
    }

    const duplicateName = room.players.find(
      (player) => !player.removed && player.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicateName) {
      socket.emit('app:error', 'That name is already taken in this room.');
      return;
    }

    const playerId = randomId('player');
    room.players.push({
      id: playerId,
      name: cleanName,
      score: 0,
      socketId: socket.id,
      sessionKey: cleanSessionKey,
      connected: true,
      kicked: false,
      removed: false,
      removedAfterRound: false,
    });

    socketToPlayer.set(socket.id, { roomCode: room.code, playerId });
    socket.join(room.code);
    socket.emit('room:joined', { roomCode: room.code, playerId, sessionKey: cleanSessionKey });
    broadcastRoom(room);
  });

  socket.on('room:leave', () => {
    const found = findPlayerBySocket(socket.id);
    if (!found) return;

    const { room, player } = found;
    player.connected = false;
    player.socketId = null;
    player.kicked = false;
    player.removedAfterRound = !isBetweenRounds(room);
    if (isBetweenRounds(room)) {
      player.removed = true;
    }
    socketToPlayer.delete(socket.id);

    cleanRemovedPlayers(room);
    assignNewHostIfNeeded(room);
    broadcastRoom(room);
    deleteRoomIfEmpty(room);
  });

  socket.on('settings:update', (settings) => {
    requirePlayer(socket, (room, player) => {
      if (!isHost(room, player.id)) {
        socket.emit('app:error', 'Only the host can change settings.');
        return;
      }

      const nextMatch = Number(settings?.matchTimerSec);
      const nextSubmission = Number(settings?.submissionTimerSec);

      if (Number.isFinite(nextMatch) && nextMatch >= 15 && nextMatch <= 300) {
        room.settings.matchTimerSec = Math.round(nextMatch);
      }
      if (Number.isFinite(nextSubmission) && nextSubmission >= 0 && nextSubmission <= 300) {
        room.settings.submissionTimerSec = Math.round(nextSubmission);
      }

      broadcastRoom(room);
    });
  });

  socket.on('host:start-round', () => {
    requirePlayer(socket, (room, player) => {
      if (!isHost(room, player.id)) {
        socket.emit('app:error', 'Only the host can start the round.');
        return;
      }
      if (!isBetweenRounds(room)) {
        socket.emit('app:error', 'You can only start a round between rounds.');
        return;
      }
      startSubmissionPhase(room);
    });
  });

  socket.on('prompt:submit', ({ text }) => {
    requirePlayer(socket, (room, player) => {
      if (room.phase !== 'submission') {
        socket.emit('app:error', 'Prompt submission is closed.');
        return;
      }
      if (player.kicked || player.removed) {
        socket.emit('app:error', 'You are no longer active in this room.');
        return;
      }

      const cleanText = sanitizeText(text, MAX_PROMPT_LENGTH);
      if (!cleanText) {
        socket.emit('app:error', 'Prompt cannot be empty.');
        return;
      }

      room.promptPool.push({
        id: randomId('prompt'),
        text: cleanText,
      });

      room.statusMessage = 'Prompts are being collected.';
      broadcastRoom(room);
    });
  });

  socket.on('host:end-submission', () => {
    requirePlayer(socket, (room, player) => {
      if (!isHost(room, player.id)) {
        socket.emit('app:error', 'Only the host can end submission.');
        return;
      }
      tryEndSubmission(room, false);
    });
  });

  socket.on('answer:submit', ({ text }) => {
    requirePlayer(socket, (room, player) => {
      if (room.phase !== 'answering') {
        socket.emit('app:error', 'Answering is closed.');
        return;
      }
      if (player.kicked || player.removed) {
        socket.emit('app:error', 'You are no longer active in this room.');
        return;
      }

      const cleanText = sanitizeText(text, MAX_ANSWER_LENGTH);
      if (!cleanText) {
        socket.emit('app:error', 'Answer cannot be empty.');
        return;
      }

      const existingIndex = room.roundState.answers.findIndex((entry) => entry.playerId === player.id);
      const answerEntry = {
        id: randomId('rawanswer'),
        playerId: player.id,
        text: cleanText,
      };

      if (existingIndex >= 0) {
        room.roundState.answers[existingIndex] = answerEntry;
      } else {
        room.roundState.answers.push(answerEntry);
      }

      room.statusMessage = 'Answers are coming in.';
      broadcastRoom(room);
    });
  });

  socket.on('host:lock-answers', () => {
    requirePlayer(socket, (room, player) => {
      if (!isHost(room, player.id)) {
        socket.emit('app:error', 'Only the host can lock answers.');
        return;
      }
      lockAnswers(room);
    });
  });

  socket.on('guesses:update', ({ guesses }) => {
    requirePlayer(socket, (room, player) => {
      if (room.phase !== 'matching') {
        socket.emit('app:error', 'Guessing is closed.');
        return;
      }
      if (player.kicked || player.removed) {
        socket.emit('app:error', 'You are no longer active in this room.');
        return;
      }

      room.roundState.guessesByPlayer[player.id] = normalizeGuessSubmission(room, player.id, guesses);
      broadcastRoom(room);
    });
  });

  socket.on('host:reveal-scores', () => {
    requirePlayer(socket, (room, player) => {
      if (!isHost(room, player.id)) {
        socket.emit('app:error', 'Only the host can reveal scores.');
        return;
      }
      revealScores(room);
    });
  });

  socket.on('player:kick', ({ playerId }) => {
    requirePlayer(socket, (room, player) => {
      if (!isHost(room, player.id)) {
        socket.emit('app:error', 'Only the host can kick players.');
        return;
      }
      if (playerId === room.hostId) {
        socket.emit('app:error', 'The host cannot kick themselves.');
        return;
      }

      const target = room.players.find((entry) => entry.id === playerId && !entry.removed);
      if (!target) {
        socket.emit('app:error', 'Player not found.');
        return;
      }

      target.connected = false;
      target.kicked = true;
      target.removedAfterRound = !isBetweenRounds(room);
      if (isBetweenRounds(room)) {
        target.removed = true;
      }

      if (target.socketId) {
        io.to(target.socketId).emit('room:kicked');
        socketToPlayer.delete(target.socketId);
      }

      assignNewHostIfNeeded(room);
      broadcastRoom(room);
      cleanRemovedPlayers(room);
      broadcastRoom(room);
      deleteRoomIfEmpty(room);
    });
  });

  socket.on('disconnect', () => {
    const found = findPlayerBySocket(socket.id);
    socketToPlayer.delete(socket.id);
    if (!found) return;

    const { room, player } = found;
    player.connected = false;
    player.socketId = null;

    assignNewHostIfNeeded(room);
    broadcastRoom(room);
    deleteRoomIfEmpty(room);
  });
});

server.listen(PORT, () => {
  console.log(`Match & Score server running on http://localhost:${PORT}`);
});
