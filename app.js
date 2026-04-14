const socket = io();

const storage = {
  get sessionKey() {
    return localStorage.getItem('mas_sessionKey') || '';
  },
  set sessionKey(value) {
    localStorage.setItem('mas_sessionKey', value);
  },
  get name() {
    return localStorage.getItem('mas_name') || '';
  },
  set name(value) {
    localStorage.setItem('mas_name', value);
  },
  get roomCode() {
    return localStorage.getItem('mas_roomCode') || '';
  },
  set roomCode(value) {
    localStorage.setItem('mas_roomCode', value);
  },
  clearRoom() {
    localStorage.removeItem('mas_roomCode');
  },
};

const state = {
  activeTab: 'create',
  roomView: null,
  playerId: null,
  promptDraft: '',
  answerDraft: '',
  toastTimer: null,
  countdownTimer: null,
};

const els = {
  landing: document.getElementById('landing'),
  gameShell: document.getElementById('game-shell'),
  landingError: document.getElementById('landing-error'),
  createForm: document.getElementById('create-form'),
  joinForm: document.getElementById('join-form'),
  createName: document.getElementById('create-name'),
  joinName: document.getElementById('join-name'),
  joinCode: document.getElementById('join-code'),
  tabButtons: [...document.querySelectorAll('.tab-btn')],
  roomCode: document.getElementById('room-code'),
  copyRoomCode: document.getElementById('copy-room-code'),
  leaveRoom: document.getElementById('leave-room'),
  phasePill: document.getElementById('phase-pill'),
  statusText: document.getElementById('status-text'),
  countdown: document.getElementById('countdown'),
  scoreboard: document.getElementById('scoreboard'),
  promptsAvailable: document.getElementById('prompts-available'),
  hostControls: document.getElementById('host-controls'),
  submissionTimer: document.getElementById('submission-timer'),
  matchTimer: document.getElementById('match-timer'),
  saveSettings: document.getElementById('save-settings'),
  hostMainAction: document.getElementById('host-main-action'),
  phaseTitle: document.getElementById('phase-title'),
  phaseSubtitle: document.getElementById('phase-subtitle'),
  phaseContent: document.getElementById('phase-content'),
  resultsPanel: document.getElementById('results-panel'),
  resultsContent: document.getElementById('results-content'),
  toast: document.getElementById('toast'),
};

function ensureSessionKey() {
  if (!storage.sessionKey) {
    storage.sessionKey = `session_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  }
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 2800);
}

function showLandingError(message) {
  els.landingError.textContent = message || '';
}

function setTab(tab) {
  state.activeTab = tab;
  els.tabButtons.forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === tab);
  });
  document.querySelectorAll('.form-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `${tab}-form`);
  });
  showLandingError('');
}

function phaseLabel(phase) {
  const map = {
    lobby: 'Lobby',
    submission: 'Prompt submission',
    promptReveal: 'Prompt reveal',
    answering: 'Answering',
    matching: 'Matching',
    results: 'Results',
  };
  return map[phase] || 'Game';
}

function phaseMeta(view) {
  switch (view.phase) {
    case 'lobby':
      return {
        title: 'Lobby',
        subtitle: 'Players can join now. Start when everyone is ready.',
      };
    case 'submission':
      return {
        title: 'Submit prompts',
        subtitle: 'Add as many prompts as you want. Names stay hidden.',
      };
    case 'promptReveal':
      return {
        title: 'Prompt selected',
        subtitle: 'This prompt was chosen at random from the pool.',
      };
    case 'answering':
      return {
        title: 'Write your answer',
        subtitle: 'One answer each. It stays hidden until the phase ends.',
      };
    case 'matching':
      return {
        title: 'Match each answer',
        subtitle: 'Each player can only be assigned once. You cannot assign yourself.',
      };
    case 'results':
      return {
        title: 'Results',
        subtitle: 'Correct matches are revealed and scores are updated.',
      };
    default:
      return { title: 'Game', subtitle: '' };
  }
}

function getSelf(view) {
  return view.players.find((player) => player.id === view.selfId);
}

function isHost(view) {
  return view.hostId === view.selfId;
}

function formatCountdown(endAt) {
  if (!endAt) return '--';
  const diff = Math.max(0, endAt - Date.now());
  const totalSeconds = Math.ceil(diff / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function mountCountdown() {
  clearInterval(state.countdownTimer);
  const tick = () => {
    els.countdown.textContent = formatCountdown(state.roomView?.phaseEndsAt);
  };
  tick();
  state.countdownTimer = setInterval(tick, 250);
}

function mainHostActionLabel(view) {
  switch (view.phase) {
    case 'lobby':
    case 'results':
      return view.roundNumber > 0 ? 'Next round' : 'Start round';
    case 'submission':
      return 'End submission';
    case 'answering':
      return 'Lock answers';
    case 'matching':
      return 'Reveal scores';
    default:
      return 'Automatic';
  }
}

function submitHostMainAction() {
  const view = state.roomView;
  if (!view || !isHost(view)) return;

  switch (view.phase) {
    case 'lobby':
    case 'results':
      socket.emit('host:start-round');
      break;
    case 'submission':
      socket.emit('host:end-submission');
      break;
    case 'answering':
      socket.emit('host:lock-answers');
      break;
    case 'matching':
      socket.emit('host:reveal-scores');
      break;
    default:
      break;
  }
}

function renderScoreboard(view) {
  const sortedPlayers = [...view.players].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });

  els.scoreboard.innerHTML = sortedPlayers
    .map((player) => {
      const badges = [];
      if (player.id === view.hostId) badges.push('<span class="host-badge">Host</span>');
      if (player.id === view.selfId) badges.push('<span class="self-badge">You</span>');
      if (!player.connected) badges.push('<span class="offline-badge">Offline</span>');

      const canKick = isHost(view) && player.id !== view.selfId;

      return `
        <div class="player-row">
          <div class="player-main">
            <div class="player-name-line">
              <span class="player-name">${escapeHtml(player.name)}</span>
              ${badges.join('')}
            </div>
            <div class="player-subline">
              <span class="score-badge">${player.score} pt${player.score === 1 ? '' : 's'}</span>
            </div>
          </div>
          ${
            canKick
              ? `<button class="ghost-btn small-btn kick-btn" data-kick-player="${player.id}" type="button">Kick</button>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  els.scoreboard.querySelectorAll('[data-kick-player]').forEach((button) => {
    button.addEventListener('click', () => {
      socket.emit('player:kick', { playerId: button.dataset.kickPlayer });
    });
  });
}

function renderHostControls(view) {
  if (!isHost(view)) {
    els.hostControls.classList.add('hidden');
    return;
  }

  els.hostControls.classList.remove('hidden');
  els.submissionTimer.value = String(view.settings.submissionTimerSec ?? 0);
  els.matchTimer.value = String(view.settings.matchTimerSec ?? 60);
  els.hostMainAction.textContent = mainHostActionLabel(view);
  els.hostMainAction.disabled = view.phase === 'promptReveal';
}

function renderLobby(view) {
  return `
    <div class="info-box stack">
      <p>Players can join using the 4-letter room code. Late joining is allowed only between rounds.</p>
      <p class="inline-note">Recommended: 4–10 players.</p>
    </div>
  `;
}

function renderSubmission(view) {
  return `
    <form id="prompt-form" class="stack">
      <label>
        <span>New prompt</span>
        <textarea id="prompt-input" maxlength="180" placeholder="The worst thing to say at a wedding"></textarea>
      </label>
      <div class="form-row">
        <button class="primary-btn" type="submit">Add prompt</button>
        <div class="info-box">
          <strong>${view.promptsAvailable}</strong>
          <p>unused prompt${view.promptsAvailable === 1 ? '' : 's'} in the pool</p>
        </div>
      </div>
      <p class="inline-note">There is no submission limit. Prompts stay anonymous and unused prompts carry into later rounds.</p>
    </form>
  `;
}

function renderPromptReveal(view) {
  return `
    <div class="stack">
      <div class="prompt-box">${escapeHtml(view.round.promptText)}</div>
      <div class="info-box">
        <p>Everyone sees the same prompt. The game moves to answering automatically.</p>
      </div>
    </div>
  `;
}

function renderAnswering(view) {
  const statusPills = view.round.answerStatus
    .map(
      (entry) =>
        `<span class="status-pill ${entry.answered ? 'done' : ''}">${escapeHtml(entry.name)} · ${
          entry.answered ? 'answered' : 'waiting'
        }</span>`
    )
    .join('');

  return `
    <div class="stack">
      <div class="prompt-box">${escapeHtml(view.round.promptText)}</div>
      <form id="answer-form" class="stack">
        <label>
          <span>Your answer</span>
          <textarea id="answer-input" maxlength="180" placeholder="Type your answer here">${escapeHtml(
            state.answerDraft || view.round.ownAnswerText || ''
          )}</textarea>
        </label>
        <div class="form-row">
          <button class="primary-btn" type="submit">${view.round.ownAnswerText ? 'Update answer' : 'Submit answer'}</button>
          <div class="info-box">
            <strong>${view.round.answerStatus.filter((entry) => entry.answered).length}</strong>
            <p>of ${view.round.answerStatus.length} answers submitted</p>
          </div>
        </div>
      </form>
      <div class="progress-card">
        <div class="section-head">
          <h3>Answer status</h3>
        </div>
        <div class="status-pill-row">${statusPills}</div>
      </div>
    </div>
  `;
}

function buildPlayerOptions(view, selectedValue, currentAnswerId, slotIndex) {
  const selectedElsewhere = new Set();
  const guesses = view.round.ownGuesses || {};

  Object.entries(guesses).forEach(([answerId, ids]) => {
    ids.forEach((id, index) => {
      if (answerId === currentAnswerId && index === slotIndex) return;
      selectedElsewhere.add(id);
    });
  });

  const eligiblePlayerIds = new Set(
    (view.round.answerStatus || [])
      .filter((entry) => entry.answered)
      .map((entry) => entry.playerId)
  );

  return view.players
    .filter((player) => player.id !== view.selfId && eligiblePlayerIds.has(player.id))
    .map((player) => {
      const selectedHere = selectedValue === player.id;
      const disabled = selectedElsewhere.has(player.id) && !selectedHere;
      return `<option value="${player.id}" ${selectedHere ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${escapeHtml(
        player.name
      )}</option>`;
    })
    .join('');
}

function renderMatching(view) {
  const answerCards = view.round.uniqueAnswers
    .map((answer) => {
      const currentSelections = Array.isArray(view.round.ownGuesses?.[answer.id]) ? view.round.ownGuesses[answer.id] : [];
      const slots = Array.from({ length: answer.count }, (_, index) => {
        const selectedValue = currentSelections[index] || '';
        return `
          <label class="assign-slot">
            <span>Match ${index + 1}</span>
            <select data-guess-answer="${answer.id}" data-guess-slot="${index}">
              <option value="">Choose player</option>
              ${buildPlayerOptions(view, selectedValue, answer.id, index)}
            </select>
          </label>
        `;
      }).join('');

      return `
        <div class="answer-card">
          <div class="answer-top">
            <div class="answer-text">${escapeHtml(answer.text)}</div>
            <span class="answer-count-badge">${answer.count === 1 ? '1 writer' : `${answer.count} writers`}</span>
          </div>
          <div class="assignment-grid">${slots}</div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="stack">
      <div class="prompt-box">${escapeHtml(view.round.promptText)}</div>
      <div class="info-box">
        <p>Assign every player exactly once across the whole list. Duplicate answers appear once but include multiple match slots.</p>
      </div>
      <div class="match-list">${answerCards}</div>
    </div>
  `;
}

function renderResults(view) {
  return `
    <div class="stack">
      <div class="prompt-box">${escapeHtml(view.round.promptText)}</div>
      <div class="info-box">
        <p>Scores are cumulative. The host can start the next round when ready.</p>
      </div>
    </div>
  `;
}

function renderResultsPanel(view) {
  if (view.phase !== 'results') {
    els.resultsPanel.classList.add('hidden');
    els.resultsContent.innerHTML = '';
    return;
  }

  els.resultsPanel.classList.remove('hidden');

  const resultCards = view.round.results
    .map((entry) => {
      const authorLabel = entry.authorNames.length > 1 ? entry.authorNames.join(' and ') : entry.authorNames[0] || 'Unknown';
      return `
        <div class="result-card">
          <div class="result-answer">
            <strong>${escapeHtml(entry.text)}</strong>
            <div class="result-authors">Written by ${escapeHtml(authorLabel)}</div>
          </div>
          <span class="answer-count-badge">${entry.count === 1 ? '1 writer' : `${entry.count} writers`}</span>
        </div>
      `;
    })
    .join('');

  const roundScores = [...view.round.roundScores]
    .sort((a, b) => b.gained - a.gained || a.name.localeCompare(b.name))
    .map(
      (entry) => `
        <div class="round-score-item">
          <strong>${escapeHtml(entry.name)}</strong>
          <span class="score-badge">+${entry.gained}</span>
        </div>
      `
    )
    .join('');

  els.resultsContent.innerHTML = `
    <div class="result-list">${resultCards}</div>
    <div class="section-head"><h3>Points gained this round</h3></div>
    <div class="round-score-list">${roundScores}</div>
  `;
}

function bindPhaseEvents(view) {
  if (view.phase === 'submission') {
    const promptInput = document.getElementById('prompt-input');
    promptInput?.addEventListener('input', () => {
      state.promptDraft = promptInput.value;
    });

    document.getElementById('prompt-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const input = document.getElementById('prompt-input');
      const text = input.value.trim();
      if (!text) {
        showToast('Enter a prompt first.');
        return;
      }
      socket.emit('prompt:submit', { text });
      state.promptDraft = '';
      input.value = '';
    });
  }

  if (view.phase === 'answering') {
    const answerInput = document.getElementById('answer-input');
    answerInput?.addEventListener('input', () => {
      state.answerDraft = answerInput.value;
    });

    document.getElementById('answer-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const input = document.getElementById('answer-input');
      const text = input.value.trim();
      if (!text) {
        showToast('Enter an answer first.');
        return;
      }
      socket.emit('answer:submit', { text });
      state.answerDraft = text;
    });
  }

  if (view.phase === 'matching') {
    document.querySelectorAll('[data-guess-answer]').forEach((select) => {
      select.addEventListener('change', () => {
        const answerId = select.dataset.guessAnswer;
        const slotIndex = Number(select.dataset.guessSlot);
        const nextGuesses = JSON.parse(JSON.stringify(view.round.ownGuesses || {}));
        const answer = view.round.uniqueAnswers.find((entry) => entry.id === answerId);
        const existing = Array.isArray(nextGuesses[answerId]) ? nextGuesses[answerId].slice() : [];
        while (existing.length < (answer?.count || 1)) {
          existing.push('');
        }
        existing[slotIndex] = select.value || '';
        nextGuesses[answerId] = existing.filter(Boolean);
        socket.emit('guesses:update', { guesses: nextGuesses });
      });
    });
  }
}

function renderPhase(view) {
  const meta = phaseMeta(view);
  els.phaseTitle.textContent = meta.title;
  els.phaseSubtitle.textContent = meta.subtitle;

  switch (view.phase) {
    case 'lobby':
      els.phaseContent.innerHTML = renderLobby(view);
      break;
    case 'submission':
      els.phaseContent.innerHTML = renderSubmission(view);
      break;
    case 'promptReveal':
      els.phaseContent.innerHTML = renderPromptReveal(view);
      break;
    case 'answering':
      els.phaseContent.innerHTML = renderAnswering(view);
      break;
    case 'matching':
      els.phaseContent.innerHTML = renderMatching(view);
      break;
    case 'results':
      els.phaseContent.innerHTML = renderResults(view);
      break;
    default:
      els.phaseContent.innerHTML = '<div class="info-box"><p>Waiting for state.</p></div>';
      break;
  }

  bindPhaseEvents(view);
}

function renderGame() {
  const view = state.roomView;
  if (!view) return;

  if (view.phase !== 'submission') {
    state.promptDraft = '';
  }
  if (view.phase !== 'answering') {
    state.answerDraft = '';
  }

  els.roomCode.textContent = view.roomCode;
  els.phasePill.textContent = phaseLabel(view.phase);
  els.statusText.textContent = view.status || '';
  els.promptsAvailable.textContent = `${view.promptsAvailable} prompt${view.promptsAvailable === 1 ? '' : 's'}`;

  renderScoreboard(view);
  renderHostControls(view);
  renderPhase(view);
  renderResultsPanel(view);
  mountCountdown();
}

function enterGame(view) {
  state.roomView = view;
  storage.roomCode = view.roomCode;
  els.landing.classList.add('hidden');
  els.gameShell.classList.remove('hidden');
  renderGame();
}

function resetToLanding(message = '') {
  state.roomView = null;
  state.playerId = null;
  clearInterval(state.countdownTimer);
  storage.clearRoom();
  els.gameShell.classList.add('hidden');
  els.landing.classList.remove('hidden');
  if (message) showToast(message);
}

els.tabButtons.forEach((button) => {
  button.addEventListener('click', () => setTab(button.dataset.tab));
});

els.createForm.addEventListener('submit', (event) => {
  event.preventDefault();
  ensureSessionKey();
  const name = els.createName.value.trim();
  if (!name) {
    showLandingError('Enter your name.');
    return;
  }
  storage.name = name;
  socket.emit('room:create', {
    name,
    sessionKey: storage.sessionKey,
  });
});

els.joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  ensureSessionKey();
  const name = els.joinName.value.trim();
  const roomCode = els.joinCode.value.trim().toUpperCase();
  if (!name || !roomCode) {
    showLandingError('Enter your name and room code.');
    return;
  }
  storage.name = name;
  storage.roomCode = roomCode;
  socket.emit('room:join', {
    roomCode,
    name,
    sessionKey: storage.sessionKey,
  });
});

els.copyRoomCode.addEventListener('click', async () => {
  const code = state.roomView?.roomCode;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    showToast('Room code copied.');
  } catch {
    showToast('Could not copy the room code.');
  }
});

els.leaveRoom.addEventListener('click', () => {
  socket.emit('room:leave');
  resetToLanding('You left the room.');
});

els.saveSettings.addEventListener('click', () => {
  const submissionTimerSec = Number(els.submissionTimer.value || 0);
  const matchTimerSec = Number(els.matchTimer.value || 60);
  socket.emit('settings:update', { submissionTimerSec, matchTimerSec });
  showToast('Settings saved.');
});

els.hostMainAction.addEventListener('click', () => {
  submitHostMainAction();
});

socket.on('room:joined', ({ roomCode, playerId, sessionKey }) => {
  state.playerId = playerId;
  storage.roomCode = roomCode;
  storage.sessionKey = sessionKey;
  showLandingError('');
});

socket.on('room:update', (view) => {
  state.playerId = view.selfId;
  enterGame(view);
});

socket.on('room:kicked', () => {
  resetToLanding('You were kicked from the room.');
});

socket.on('app:error', (message) => {
  if (state.roomView) {
    showToast(message);
  } else {
    showLandingError(message);
  }
});

socket.on('connect_error', () => {
  showToast('Connection failed.');
});

socket.on('disconnect', () => {
  if (state.roomView) {
    showToast('Disconnected. Trying to reconnect.');
  }
});

function prefill() {
  ensureSessionKey();
  els.createName.value = storage.name;
  els.joinName.value = storage.name;
  els.joinCode.value = storage.roomCode;
}

prefill();
setTab('create');
