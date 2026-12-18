// One script for the two pages shown on stream. The dashboard is React, in ../web. Names and chat text come from strangers, so
// everything is written with textContent and never parsed as markup.
import { openStream } from '/ui/stream.js';

const view = document.body.dataset.view;
const $ = (id) => document.getElementById(id);
const OVERLAY_CHIP_LIMIT = 8;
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

// --- live updates ---

const render = { full: renderFull, overlay: renderOverlay }[view];
let shownGame = null;
let bootId = null;

// Asks first, because a reload that brings this same page again would never end.
async function loadOtherPage() {
  const answer = await fetch(location.href);
  if (answer.ok && !(await answer.text()).includes('src="/client.js"')) location.reload();
}

function show(state) {
  // The Game setting changed. /full and /overlay are answered with the selected game's page, so load it.
  // Only on a change: if the other game's pages are not built, this page is served again and stays blank.
  if (shownGame && state.game !== shownGame) return location.reload();
  // Changed before the first message: this page was loaded for Trapdoors, or the other game's pages are not built.
  if (!shownGame && state.game !== 'trapdoors') loadOtherPage();
  shownGame = state.game;
  // The server was restarted and may have new pages. Every other page reloads then too.
  if (bootId && state.bootId !== bootId) return location.reload();
  bootId = state.bootId;
  // The Game setting picked another game: these pages show nothing of it.
  const otherGame = state.game !== 'trapdoors';
  document.body.hidden = otherGame;
  if (otherGame) return;
  latest = state;
  latestAt = performance.now();
  render(state);
  renderTimer();
}

setInterval(renderTimer, TIMER_MS);
openStream({ onState: show });
