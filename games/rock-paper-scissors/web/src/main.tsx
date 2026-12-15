// The rock paper scissors dashboard. Everything shown comes from the public event stream, so this page
// cannot know the split before the reveal, with one exception: after Show the split is clicked it asks the
// server for the split, a request that needs the control token. Names come from strangers; React writes
// them as plain text.
import { StrictMode, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Stage } from './Stage';
import { HANDS, SIDES, SIDE_NAMES, useLive, type Hand, type Match, type Result, type Side, type Split } from './live';
import { clock } from './view.js';

const WINS: Record<Hand, string> = { rock: 'Rock crushes scissors', paper: 'Paper covers rock', scissors: 'Scissors cut paper' };
const FAKES_PER_PRESS = 5;
const SPLIT_MS = 1000;
const token = document.querySelector<HTMLMetaElement>('meta[name="control-token"]')?.content ?? '';

interface Answer<T> {
  data: T | null;
  error: string | null;
}

/** A control action. Only this page can send one: it carries the control token. */
async function post<T>(action: string, body: object = {}): Promise<Answer<T>> {
  try {
    const response = await fetch(`/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Control-Token': token },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as { success: boolean; data?: T | null; error: string | null };
    return result.success ? { data: result.data ?? null, error: null } : { data: null, error: result.error ?? 'The server refused.' };
  } catch {
    return { data: null, error: 'Could not reach the server. Is it still running?' };
  }
}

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
  const { state, isLive, now } = useLive();
  const [error, setError] = useState('');
  // Never saved: every load of the dashboard starts with the split hidden.
  const [isSplitShown, setIsSplitShown] = useState(false);
  const [split, setSplit] = useState<Split | null>(null);
  const isAsking = isSplitShown && state?.game === 'rps';

  useEffect(() => {
    // The split is asked for only after Show the split was clicked, and no longer once it is hidden again.
    if (!isAsking) return;
    let isStopped = false;
    const ask = async () => {
      const answer = await post<Split>('split');
      if (isStopped) return;
      setSplit(answer.data);
      if (answer.error) setError(answer.error);
    };
    void ask();
    const asking = setInterval(() => void ask(), SPLIT_MS);
    return () => {
      isStopped = true;
      clearInterval(asking);
      setSplit(null);
    };
  }, [isAsking]);

  const act = async (action: string, body: object = {}): Promise<void> => {
    setError('');
    const answer = await post(action, body);
    if (answer.error) setError(answer.error);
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
  const left = endsAt === null ? '' : clock(endsAt - now);
  return (
    <main>
      <h1>streamDaddy: rock paper scissors</h1>
      <p role="status">{isLive ? 'Live' : 'Connection lost. Reconnecting…'}</p>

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

      <h2>What viewers see</h2>
      <p>
        The overlay, as it is on stream now. In OBS the pages are the same addresses as for Trapdoors:{' '}
        <code>{location.origin}/full</code> at 1920 by 1080 and <code>{location.origin}/overlay</code> at 400 by 300.
      </p>
      <div className="rps-preview"><Stage match={state} now={now} view="overlay" /></div>

      <h2>The split</h2>
      <p>Votes are private until the reveal. If this page can be seen on stream, keep the split hidden: it tells the other chat what to throw.</p>
      <p><button type="button" aria-pressed={isSplitShown} onClick={() => setIsSplitShown((shown) => !shown)}>{isSplitShown ? 'Hide the split' : 'Show the split'}</button></p>
      {isSplitShown && (
        <div role="status">
          {split
            ? SIDES.map((side: Side) => <p key={side}>{SIDE_NAMES[side]}: {HANDS.map((hand) => `${hand} ${split[side][hand]}`).join(', ')}.</p>)
            : <p>Asking…</p>}
        </div>
      )}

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
