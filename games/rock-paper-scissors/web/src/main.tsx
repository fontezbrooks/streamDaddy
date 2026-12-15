// The rock paper scissors dashboard: bare, text only. The overlay and the full view come later.
// Everything shown comes from the public event stream, so this page cannot know the split before
// the reveal. Names come from strangers; React writes them as plain text.
import { StrictMode, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';

type Side = 'twitch' | 'youtube';
type Hand = 'rock' | 'paper' | 'scissors';
type PerSide<T> = Record<Side, T>;

interface Result {
  hands: PerSide<Hand | null>;
  split: PerSide<Record<Hand, number>>;
  tied: PerSide<boolean>;
  outcome: Side | 'draw' | 'void';
}

interface Settings {
  joinSeconds: number;
  voteSeconds: number;
  graceSeconds: number;
  auto: boolean;
}

interface Match {
  game: 'rps';
  phase: 'idle' | 'joining' | 'vote' | 'lock' | 'reveal' | 'finished';
  joined: PerSide<number>;
  newest: PerSide<string[]>;
  voters: PerSide<number>;
  replay: number;
  result: Result | null;
  winner: Side | null;
  endsAt: number | null;
  settings: Settings;
  notice: string | null;
}

/** What the server sends to every page. `now` is the server's clock; `bootId` changes when it restarts. */
type ServerState = (Match | { game: 'trapdoors' }) & { bootId: string; now: number };

const SIDES: Side[] = ['twitch', 'youtube'];
const SIDE_NAMES: PerSide<string> = { twitch: 'Twitch chat', youtube: 'YouTube chat' };
const WINS: Record<Hand, string> = { rock: 'Rock crushes scissors', paper: 'Paper covers rock', scissors: 'Scissors cut paper' };
const CLOCK_MS = 250;
const RELOAD_MS = 2000;
const FAKES_PER_PRESS = 5;
const token = document.querySelector<HTMLMetaElement>('meta[name="control-token"]')?.content ?? '';

const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

const perSide = (text: (side: Side) => string): string => SIDES.map(text).join(', ');

function resultLines({ hands, split, tied, outcome }: Result): string[] {
  const thrown = SIDES.map((side) => {
    const hand = hands[side];
    const how = hand === null ? 'threw nothing: nobody voted' : `threw ${hand}${tied[side] ? ' (the side was split, so the hand was a random pick among its top hands)' : ''}`;
    return `${SIDE_NAMES[side]} ${how}. Votes: rock ${split[side].rock}, paper ${split[side].paper}, scissors ${split[side].scissors}.`;
  });
  if (outcome === 'void') return [...thrown, 'Nobody voted. The round is void.'];
  if (outcome === 'draw') return [...thrown, `Both threw ${hands.twitch}. A draw.`];
  const winningHand = hands[outcome];
  const bothThrew = SIDES.every((side) => hands[side] !== null);
  const why = bothThrew && winningHand ? `${WINS[winningHand]}.` : 'The other side did not vote.';
  return [...thrown, `${why} ${SIDE_NAMES[outcome]} takes the point.`];
}

/** The whole match as lines of text. `left` is the time left in the current stage. */
function matchLines(match: Match, left: string): string[] {
  const votesIn = `Votes in: ${perSide((side) => `${SIDE_NAMES[side]} ${match.voters[side]}`)}.`;
  switch (match.phase) {
    case 'idle':
      return [match.notice ?? 'No match.', 'Press Open match when you are ready.'];
    case 'joining': {
      const ready = SIDES.every((side) => match.joined[side] > 0);
      return [
        'Joining is open. Viewers type !join in chat.',
        ready ? `The vote opens in ${left}.` : `Waiting for at least one player on each side. The countdown restarts in ${left}.`,
        ...SIDES.map((side) => `${SIDE_NAMES[side]}: ${match.joined[side]} joined${match.newest[side].length ? `. Newest: ${match.newest[side].join(', ')}` : ''}.`),
      ];
    }
    case 'vote':
      return [
        `${match.replay ? `Replay ${match.replay} after a draw. ` : ''}Vote: ${left} left. Viewers type !rock, !paper or !scissors.`,
        votesIn,
      ];
    case 'lock':
      return ['Locked. Votes still count for a few seconds, for viewers who see the stream late.', votesIn];
    case 'reveal':
      return match.result ? ['The reveal.', ...resultLines(match.result)] : [];
    case 'finished':
      return [
        ...(match.result ? resultLines(match.result) : []),
        match.winner ? `Match over. ${SIDE_NAMES[match.winner]} wins.` : 'Match over. Still a draw after the replays, so nobody wins.',
        ...(match.endsAt === null ? [] : [`Joining reopens in ${left}.`]),
      ];
  }
}

function App() {
  const [state, setState] = useState<ServerState | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState('');
  const [, setBeat] = useState(0);
  const receivedAt = useRef(0);
  const bootId = useRef<string | null>(null);

  useEffect(() => {
    const source = new EventSource('/events');
    source.onmessage = (message: MessageEvent<string>) => {
      const next = JSON.parse(message.data) as ServerState;
      // A restarted server has a new control token, so the page must reload.
      if (bootId.current && next.bootId !== bootId.current) return location.reload();
      bootId.current = next.bootId;
      receivedAt.current = performance.now();
      setLive(true);
      setState(next);
    };
    source.onerror = () => {
      setLive(false);
      // EventSource retries by itself unless the browser gave up on it.
      if (source.readyState === EventSource.CLOSED) setTimeout(() => location.reload(), RELOAD_MS);
    };
    // The countdown is redrawn from the server's time, so a wrong clock on this computer does not matter.
    const beat = setInterval(() => setBeat((count) => count + 1), CLOCK_MS);
    return () => {
      source.close();
      clearInterval(beat);
    };
  }, []);

  const act = async (action: string, body: object = {}): Promise<void> => {
    setError('');
    try {
      const response = await fetch(`/api/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Control-Token': token },
        body: JSON.stringify(body),
      });
      const result = (await response.json()) as { success: boolean; error: string | null };
      if (!result.success) setError(result.error ?? 'The server refused.');
    } catch {
      setError('Could not reach the server. Is it still running?');
    }
  };

  const saveSettings = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void act('settings', {
      joinSeconds: Number(form.get('joinSeconds')),
      voteSeconds: Number(form.get('voteSeconds')),
      graceSeconds: Number(form.get('graceSeconds')),
      auto: form.get('auto') === 'on',
    });
  };

  const say = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void act('sim-say', { name: form.get('name'), side: form.get('side'), text: form.get('text') });
  };

  if (!state) return <p role="status">Connecting…</p>;
  if (state.game !== 'rps') {
    return (
      <main>
        <h1>streamDaddy: rock paper scissors</h1>
        <p>Trapdoors is the selected game. <a href="/dashboard">Open its dashboard</a>, or switch.</p>
        <button type="button" onClick={() => void act('settings', { game: 'rps' })}>Switch to rock paper scissors</button>
        <p role="alert">{error}</p>
      </main>
    );
  }

  const { phase, settings, endsAt } = state;
  const serverNow = state.now + (performance.now() - receivedAt.current);
  const left = endsAt === null ? '' : clock(endsAt - serverNow);
  return (
    <main>
      <h1>streamDaddy: rock paper scissors</h1>
      <p role="status">{live ? 'Live' : 'Connection lost. Reconnecting…'}</p>

      <h2>Match</h2>
      <div id="match" role="status">
        {matchLines(state, left).map((line) => <p key={line}>{line}</p>)}
      </div>
      <p>
        <button type="button" disabled={phase !== 'idle' && phase !== 'finished'} onClick={() => void act('open')}>{phase === 'finished' ? 'Rematch' : 'Open match'}</button>{' '}
        <button type="button" disabled={phase !== 'joining'} onClick={() => void act('start')}>Start now</button>{' '}
        <button type="button" disabled={phase === 'idle'} onClick={() => void act('end')}>End match</button>
      </p>
      <p role="alert">{error}</p>

      <h2>Fake chatters</h2>
      <p>
        {SIDES.map((side) => (
          <button key={side} type="button" onClick={() => void act('sim-join', { count: FAKES_PER_PRESS, side })}>
            Add {FAKES_PER_PRESS} to {SIDE_NAMES[side]}
          </button>
        ))}{' '}
        <button type="button" onClick={() => void act('sim-vote')}>Fake votes</button>
      </p>
      <form onSubmit={say}>
        <label>Name <input name="name" maxLength={60} defaultValue="Tester" /></label>{' '}
        <label>Side <select name="side">{SIDES.map((side) => <option key={side} value={side}>{SIDE_NAMES[side]}</option>)}</select></label>{' '}
        <label>Message <input name="text" maxLength={200} defaultValue="!join" /></label>{' '}
        <button type="submit">Say it</button>
      </form>

      <h2>Settings</h2>
      {/* The key resets the form when the saved settings change, and only then. */}
      <form key={JSON.stringify(settings)} onSubmit={saveSettings}>
        <label>Join countdown, seconds <input name="joinSeconds" type="number" min={5} max={600} defaultValue={settings.joinSeconds} /></label>{' '}
        <label>Vote time, seconds <input name="voteSeconds" type="number" min={10} max={60} defaultValue={settings.voteSeconds} /></label>{' '}
        <label>Grace for stream delay, seconds <input name="graceSeconds" type="number" min={0} max={30} defaultValue={settings.graceSeconds} /></label>{' '}
        <label><input name="auto" type="checkbox" defaultChecked={settings.auto} /> Auto rematch</label>{' '}
        <button type="submit">Save</button>
      </form>

      <h2>Game</h2>
      <p><button type="button" disabled={phase !== 'idle'} onClick={() => void act('settings', { game: 'trapdoors' })}>Switch to Trapdoors</button></p>
    </main>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
