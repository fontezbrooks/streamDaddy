// One script for the two pages shown on stream. The dashboard is React, in main.tsx. Names and chat text come from strangers, so
// everything is written with textContent and never parsed as markup.
import type { StateOf } from '../../../../shared/messages.ts';
import type { GameName } from '../../../../shared/types.ts';
import { openStream, publicState } from '../../../../shared/ui/stream.ts';
import type { FeedItem, Player } from '../../types.ts';

type State = StateOf<'trapdoors'>;
/** What the tile of a player shows as just happened. */
interface Happened { readonly type: FeedItem['type'] | 'joined'; readonly playerId: string | undefined }

const view = document.body.dataset.view;
/** An element of the page. The two pages have the ones their view uses. */
const $ = (id: string): HTMLElement => {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Expected an element with the id ${id}.`);
  return found;
};
const OVERLAY_CHIP_LIMIT = 8;
const PLATFORM_TAGS: Readonly<Record<string, string>> = { twitch: 'TW', youtube: 'YT', sim: 'SIM' };

const el = (tag: string, className: string, text?: string): HTMLElement => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const tagOf = (platform: string): string => PLATFORM_TAGS[platform] ?? platform.slice(0, 3).toUpperCase();
const alive = (state: State): readonly Player[] => state.players.filter((player) => !player.out);
const lastEvent = (state: State): FeedItem | undefined => state.round?.feed.at(-1);
const eventText = (event: FeedItem): string => (event.type === 'drop' ? `${event.name} fell through!` : `${event.name}'s trapdoor rattles…`);

const MIN_PLAYERS = 2;
const TIMER_MS = 250;
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

// Countdowns use the server's time from the last update plus the time this page
// has measured since, so a wrong clock on this computer does not matter.
let latest: State | null = null;
let latestAt = 0;
const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const missing = (state: State): number => MIN_PLAYERS - state.players.length;
const needText = (state: State): string => `Need ${plural(missing(state), 'more player')}`;

function timerText(state: State): string {
  const now = state.now + (performance.now() - latestAt);
  // With too few players the countdown restarts or joining closes, so it is not called a start.
  if (state.phase === 'joining' && state.joinEndsAt !== null) return `${missing(state) > 0 ? '' : 'Starts in '}${clock(state.joinEndsAt - now)}`;
  if (state.phase === 'running' && state.round) return `${clock(state.round.startedAt + state.round.durationMs - now)} left`;
  if (state.phase === 'finished' && state.reopenAt) return `Next round in ${clock(state.reopenAt - now)}`;
  return '';
}
const renderTimer = (): void => { if (latest) $('timer').textContent = timerText(latest); };

function headline(state: State): readonly [title: string, sub: string] {
  if (state.phase === 'joining') {
    const count = state.players.length;
    return ['Type !join in chat', missing(state) > 0 ? `${count} in. ${needText(state)}` : `${count} players in`];
  }
  if (state.phase === 'running') {
    const event = lastEvent(state);
    return [`${alive(state).length} left`, event ? eventText(event) : 'The floor is creaking…'];
  }
  if (state.phase === 'finished' && state.winner) return [`${state.winner.name} wins!`, `Last one standing of ${state.players.length}`];
  return ['Next round soon', state.lastWinner ? `Last winner: ${state.lastWinner.name}` : 'Waiting for the streamer'];
}

function playerTile(player: Player, event: Happened | undefined): HTMLElement {
  const tile = el('li', `tile ${player.out ? 'out' : ''}`);
  if (event?.playerId === player.id) tile.classList.add(event.type);
  tile.append(el('span', 'name', player.name), el('span', `tag ${player.platform}`, tagOf(player.platform)));
  return tile;
}

let progressFor: number | null = null;
function renderProgress({ phase, round, now }: State): void {
  const bar = $('progress-bar');
  const running = phase === 'running';
  bar.parentElement?.toggleAttribute('hidden', !running);
  if (!running || !round || progressFor === round.startedAt) return;
  progressFor = round.startedAt;
  bar.style.animation = 'none';
  void bar.offsetWidth; // restart the CSS animation
  bar.style.animation = `fill ${round.durationMs}ms linear ${round.startedAt - now}ms both`;
}

function renderFull(state: State): void {
  const [title, sub] = headline(state);
  $('headline').textContent = title;
  $('sub').textContent = sub;
  document.body.dataset.phase = state.phase;
  renderProgress(state);
  const event: Happened | undefined = state.phase === 'joining' ? { type: 'joined', playerId: state.players.at(-1)?.id } : lastEvent(state);
  const tiles = state.players.map((player) => {
    const tile = playerTile(player, event);
    if (state.winner?.id === player.id) tile.classList.add('winner');
    return tile;
  });
  $('grid').replaceChildren(...tiles);
}

function renderOverlay(state: State): void {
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

const render = view === 'overlay' ? renderOverlay : renderFull;
let shownGame: GameName | null = null;
let bootId: string | null = null;

// Asks first: if the other game's page is not built, a reload would leave an error page in OBS.
async function loadOtherPage(): Promise<void> {
  const answer = await fetch(location.href);
  if (answer.ok) location.reload();
}

function show(message: unknown): void {
  const state = publicState(message);
  // The Game setting changed. /full and /overlay are answered with the selected game's page, so load it.
  if (shownGame && state.game !== shownGame) return location.reload();
  // Changed before the first message: this page was loaded for Trapdoors.
  if (!shownGame && state.game !== 'trapdoors') void loadOtherPage();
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
