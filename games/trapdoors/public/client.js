// One script for all three pages. Names and chat text come from strangers, so
// everything is written with textContent and never parsed as markup.
const view = document.body.dataset.view;
const $ = (id) => document.getElementById(id);
const RECONNECT_MS = 2000;
const OVERLAY_CHIP_LIMIT = 8;
const PLATFORM_LABELS = { twitch: 'Twitch', youtube: 'YouTube', sim: 'Simulator' };
const PLATFORM_TAGS = { twitch: 'TW', youtube: 'YT', sim: 'SIM' };

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const tagOf = (platform) => PLATFORM_TAGS[platform] ?? String(platform).slice(0, 3).toUpperCase();
const alive = (state) => state.players.filter((player) => !player.out);
const lastEvent = (state) => state.round?.feed.at(-1);
const eventText = (event) => (event.type === 'drop' ? `${event.name} fell through!` : `${event.name}'s trapdoor rattles…`);

const MIN_PLAYERS = 2;
const TIMER_MS = 250;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Countdowns use the server's time from the last update plus the time this page
// has measured since, so a wrong clock on this computer does not matter.
let latest = null;
let latestAt = 0;
const serverNow = () => latest.now + (performance.now() - latestAt);
const clock = (ms) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const missing = (state) => MIN_PLAYERS - state.players.length;
const needText = (state) => `Need ${plural(missing(state), 'more player')}`;

function timerText(state) {
  const now = serverNow();
  // With too few players the countdown restarts or joining closes, so it is not called a start.
  if (state.phase === 'joining') return `${missing(state) > 0 ? '' : 'Starts in '}${clock(state.joinEndsAt - now)}`;
  if (state.phase === 'running') return `${clock(state.round.startedAt + state.round.durationMs - now)} left`;
  if (state.phase === 'finished' && state.reopenAt) return `Next round in ${clock(state.reopenAt - now)}`;
  return '';
}
const renderTimer = () => { if (latest) $('timer').textContent = timerText(latest); };

function headline(state) {
  if (state.phase === 'joining') {
    const count = state.players.length;
    return ['Type !join in chat', missing(state) > 0 ? `${count} in. ${needText(state)}` : `${count} players in`];
  }
  if (state.phase === 'running') {
    const event = lastEvent(state);
    return [`${alive(state).length} left`, event ? eventText(event) : 'The floor is creaking…'];
  }
  if (state.phase === 'finished') return [`${state.winner.name} wins!`, `Last one standing of ${state.players.length}`];
  return ['Next round soon', state.lastWinner ? `Last winner: ${state.lastWinner.name}` : 'Waiting for the streamer'];
}

function playerTile(player, event) {
  const tile = el('li', `tile ${player.out ? 'out' : ''}`);
  if (event?.playerId === player.id) tile.classList.add(event.type);
  tile.append(el('span', 'name', player.name), el('span', `tag ${player.platform}`, tagOf(player.platform)));
  return tile;
}

let progressFor = null;
function renderProgress(state) {
  const bar = $('progress-bar');
  const running = state.phase === 'running';
  bar.parentElement.hidden = !running;
  if (!running || progressFor === state.round.startedAt) return;
  progressFor = state.round.startedAt;
  bar.style.animation = 'none';
  void bar.offsetWidth; // restart the CSS animation
  bar.style.animation = `fill ${state.round.durationMs}ms linear ${state.round.startedAt - state.now}ms both`;
}

function renderFull(state) {
  const [title, sub] = headline(state);
  $('headline').textContent = title;
  $('sub').textContent = sub;
  document.body.dataset.phase = state.phase;
  renderProgress(state);
  const event = state.phase === 'joining' ? { type: 'joined', playerId: state.players.at(-1)?.id } : lastEvent(state);
  const tiles = state.players.map((player) => {
    const tile = playerTile(player, event);
    if (state.winner?.id === player.id) tile.classList.add('winner');
    return tile;
  });
  $('grid').replaceChildren(...tiles);
}

function renderOverlay(state) {
  const [title, sub] = headline(state);
  $('panel').hidden = state.phase === 'idle';
  document.body.dataset.phase = state.phase;
  $('headline').textContent = title;
  $('sub').textContent = sub;
  const remaining = alive(state);
  const showChips = state.phase === 'running' && remaining.length <= OVERLAY_CHIP_LIMIT;
  $('chips').replaceChildren(...(showChips ? remaining.map((player) => el('li', 'chip', player.name)) : []));
}

// --- dashboard ---

const PHASE_TEXT = {
  idle: 'No round. Press Open round when you are ready.',
  joining: 'Joining is open. Viewers type !join in chat.',
  running: 'Round in progress.',
  finished: 'Round over.',
};

// The sign-in code comes back from the Connect Twitch request, to this page only.
let twitchCode = null;
let lastTwitch;
const TWITCH_STATUS = { connected: 'Connected.', pending: 'Waiting for you to approve on Twitch…', idle: 'Not connected.', unconfigured: 'Not set up.', manual: 'Using a pasted token.' };

function renderTwitch(twitch = { status: 'unconfigured', message: 'Twitch sign-in is not set up.' }) {
  lastTwitch = twitch;
  const pending = twitch.status === 'pending';
  const connected = twitch.status === 'connected';
  if (!pending) twitchCode = null;
  $('twitch-status').textContent = connected && twitch.login ? `Connected as ${twitch.login}.` : TWITCH_STATUS[twitch.status];
  $('twitch-message').textContent = twitch.message ?? '';
  $('twitch-steps').hidden = !twitchCode;
  if (twitchCode) {
    $('twitch-link').href = twitchCode.verificationUri;
    $('twitch-code').textContent = twitchCode.userCode;
    $('twitch-expiry').textContent = `The code works until ${new Date(twitchCode.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
  }
  const connect = $('twitch-connect');
  connect.hidden = connected || Boolean(twitchCode);
  connect.disabled = twitch.status === 'unconfigured' || twitch.status === 'manual';
  connect.textContent = pending ? 'Show the code again' : 'Connect Twitch';
  $('twitch-disconnect').hidden = !connected && !pending;
  $('twitch-disconnect').textContent = pending ? 'Cancel' : 'Disconnect';
}

const SETTING_FIELDS = { joinSeconds: 'set-join', roundSeconds: 'set-round', maxPlayers: 'set-limit' };
let shownSettings = '';

// Only when the saved settings change, so typing in the form is not undone by every update.
function renderSettings(settings) {
  const key = JSON.stringify(settings);
  if (key === shownSettings) return;
  shownSettings = key;
  for (const [name, id] of Object.entries(SETTING_FIELDS)) $(id).value = settings[name];
  $('set-auto').checked = settings.auto;
}

function renderDashboard(state) {
  renderTwitch(state.twitch);
  renderSettings(state.settings);
  $('youtube-warning').textContent = state.youtubeWarning ?? '';
  $('youtube-warning').hidden = !state.youtubeWarning;
  const count = state.players.length;
  const waiting = state.phase === 'joining' && missing(state) > 0;
  $('phase').textContent = state.phase === 'finished' ? `Round over. ${state.winner.name} won.`
    : waiting ? `Joining is open. ${needText(state)} before a round can start; the countdown restarts a few times, then joining closes.`
      : state.phase === 'idle' && state.notice ? `${state.notice} Press Open round to start again.` : PHASE_TEXT[state.phase];
  $('open').disabled = state.phase === 'running' || state.phase === 'joining';
  $('start').disabled = state.phase !== 'joining' || count < MIN_PLAYERS;
  $('end').disabled = state.phase === 'idle';
  $('last-winner').textContent = state.lastWinner ? `${state.lastWinner.name} (${PLATFORM_LABELS[state.lastWinner.platform] ?? state.lastWinner.platform})` : 'none yet';
  $('player-count').textContent = `(${count} in, ${state.settings.maxPlayers ? `the round starts at ${state.settings.maxPlayers}` : 'no limit'})`;
  $('players').replaceChildren(...state.players.map((player) => playerTile(player)));
  $('chats').replaceChildren(...state.chats.map((chat) => {
    const item = el('li', `chat ${chat.status}`);
    item.append(el('strong', '', PLATFORM_LABELS[chat.platform] ?? chat.platform), el('span', 'status', chat.status), el('span', 'detail', chat.detail ?? ''));
    return item;
  }));
}

function setUpDashboard() {
  const token = document.querySelector('meta[name="control-token"]').content;
  /** @returns {Promise<any>} the action's data, or null if it failed */
  const act = async (action, body = {}, errorId = 'error') => {
    $(errorId).textContent = '';
    try {
      const response = await fetch(`/api/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Control-Token': token },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!result.success) $(errorId).textContent = result.error;
      return result.success ? result.data : null;
    } catch {
      $(errorId).textContent = 'Could not reach the server. Is it still running?';
      return null;
    }
  };
  $('twitch-connect').addEventListener('click', async () => {
    $('twitch-connect').disabled = true; // one request at a time; the next render sets it back
    const code = await act('twitch-connect', {}, 'twitch-error');
    if (code?.verificationUri?.startsWith('https://')) twitchCode = code;
    renderTwitch(lastTwitch);
  });
  $('twitch-disconnect').addEventListener('click', () => act('twitch-disconnect', {}, 'twitch-error'));
  $('use-trapdoors').addEventListener('click', () => act('settings', { game: 'trapdoors' }, 'game-error'));
  $('open').addEventListener('click', () => act('open'));
  $('start').addEventListener('click', () => act('start'));
  $('end').addEventListener('click', () => act('end'));
  $('settings').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('settings-saved').textContent = '';
    const body = { auto: $('set-auto').checked };
    for (const [name, id] of Object.entries(SETTING_FIELDS)) body[name] = Number($(id).value);
    await act('settings', body, 'settings-error');
    // A refused value stays in the form so it can be corrected; the server kept the old settings.
    if (!$('settings-error').textContent) $('settings-saved').textContent = 'Saved.';
  });
  $('sim-join').addEventListener('submit', (event) => {
    event.preventDefault();
    act('sim-join', { count: Number($('sim-count').value) });
  });
  $('sim-say').addEventListener('submit', (event) => {
    event.preventDefault();
    act('sim-say', { name: $('sim-name').value, text: $('sim-text').value });
  });
  $('full-url').textContent = `${location.origin}/full`;
  $('overlay-url').textContent = `${location.origin}/overlay`;
}

// --- live updates ---

const render = { dashboard: renderDashboard, full: renderFull, overlay: renderOverlay }[view];
let bootId = null;
let shownGame = null;

function setConnected(connected) {
  document.body.dataset.conn = connected ? 'ok' : 'lost';
  if (view === 'dashboard') $('conn').textContent = connected ? 'Live' : 'Connection lost. Reconnecting…';
}

function connect() {
  const source = new EventSource('/events');
  source.onmessage = (message) => {
    const state = JSON.parse(message.data);
    // A restarted server has a new control token, so the dashboard must reload.
    if (bootId && state.bootId !== bootId && view === 'dashboard') return location.reload();
    bootId = state.bootId;
    // The Game setting changed. /full and /overlay are answered with the selected game's page, so load it.
    // Only on a change: if the other game's pages are not built, this page is served again and stays blank.
    if (shownGame && state.game !== shownGame && view !== 'dashboard') return location.reload();
    shownGame = state.game;
    setConnected(true);
    // The Game setting picked another game: these pages show nothing of it.
    const otherGame = state.game !== 'trapdoors';
    if (view === 'dashboard') {
      $('other-game').hidden = !otherGame;
      document.querySelector('main').hidden = otherGame;
    } else {
      document.body.hidden = otherGame;
    }
    if (otherGame) return;
    latest = state;
    latestAt = performance.now();
    render(state);
    renderTimer();
  };
  source.onerror = () => {
    setConnected(false);
    // EventSource retries by itself unless the browser gave up on it.
    if (source.readyState !== EventSource.CLOSED) return;
    source.close();
    setTimeout(connect, RECONNECT_MS);
  };
}

if (view === 'dashboard') setUpDashboard();
setInterval(renderTimer, TIMER_MS);
connect();
