// The rock paper scissors dashboard. Everything shown comes from the public event stream, so this page
// cannot know the split before the reveal, with one exception: after Show the split is clicked it asks the
// server for the split, a request that needs the control token. In a match against the streamer the pick is
// sent from here and never shown back: the page keeps "picked" and not the hand. Names come from strangers;
// React writes them as plain text.
import { StrictMode, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Stage } from './Stage';
import { CHATS, HANDS, STREAMER, useLive, type Hand, type Match, type Result, type Side, type Split } from './live';
import { clock, overDetail, scoreLine, sideNames, streakText } from './view.js';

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

type Names = Record<string, string>;
const VERSUS = [
  ['auto', 'Decided by the connected chats'],
  ['chats', 'Two chats (to test with fake chatters)'],
  ['streamer', 'One chat against you (to test with fake chatters)'],
] as const;
const chatsOf = (match: Match): Side[] => match.sides.filter((side) => side !== STREAMER);
const votesText = (votes: Record<Hand, number>): string => HANDS.map((hand) => `${hand} ${votes[hand]}`).join(', ');

function resultLines({ hands, split, tied, outcome, house, clutch }: Result, sides: Side[], names: Names): string[] {
  const thrown = sides.map((side) => {
    const hand = hands[side];
    const votes = split[side];
    if (!votes) return house ? `You did not pick in time, so the house picked for you: ${hand}.` : hand ? `You threw ${hand}.` : 'You did not pick.';
    const how = hand === null ? 'threw nothing: nobody voted' : `threw ${hand}${tied[side] ? ' (the side was split, so the hand was a random pick among its top hands)' : ''}`;
    return `${names[side]} ${how}.${hand === null ? '' : ` Votes: ${votesText(votes)}.`}`;
  });
  if (outcome === 'void') return [...thrown, 'Nobody voted. The round is void.'];
  if (outcome === 'draw') return [...thrown, `Both threw ${hands[sides[0]]}. A draw.`];
  const winningHand = hands[outcome];
  const bothThrew = sides.every((side) => hands[side] !== null);
  const why = bothThrew && winningHand ? `${WINS[winningHand]}.` : 'The other side did not vote.';
  return [...thrown, `${why} ${names[outcome]} takes the point.`, ...(clutch ? [`Clutch pick: ${clutch.name}.`] : [])];
}

/** The whole match as lines of text. `left` is the time left in the current stage. */
function matchLines(match: Match, left: string): string[] {
  const names: Names = sideNames(match);
  const chats = chatsOf(match);
  const isAgainstStreamer = match.sides.includes(STREAMER);
  const score = scoreLine(match);
  const scoreLines = score ? [`Round ${match.round}, first to ${match.target} points. ${names[match.sides[0]]} ${score} ${names[match.sides[1]]}.`] : [];
  const votesIn = `Votes in: ${chats.map((side) => `${names[side]} ${match.voters[side]}`).join(', ')}.`;
  switch (match.phase) {
    case 'idle':
      return [match.notice ?? 'No match.', 'Press Open match when you are ready.'];
    case 'joining': {
      const ready = chats.every((side) => match.joined[side] > 0);
      const needed = isAgainstStreamer ? 'in the chat' : 'on each side';
      return [
        `${isAgainstStreamer ? `This match is ${names[chats[0]]} against you. ` : ''}Joining is open. Viewers type !join in chat.`,
        ready ? `The vote opens in ${left}.` : `Waiting for at least one player ${needed}. The countdown restarts in ${left}.`,
        ...chats.map((side) => `${names[side]}: ${match.joined[side]} joined${match.newest[side].length ? `. Newest: ${match.newest[side].join(', ')}` : ''}.`),
      ];
    }
    case 'vote':
      return [
        ...(match.notice ? [match.notice] : []),
        ...scoreLines,
        `${match.replay ? `Replay ${match.replay} after a draw. ` : ''}Vote: ${left} left. Viewers type !rock, !paper or !scissors.`,
        votesIn,
      ];
    case 'lock':
      return ['Locked. Votes still count for a few seconds, for viewers who see the stream late.', ...scoreLines, votesIn];
    case 'reveal':
      return match.result ? ['The reveal.', ...resultLines(match.result, match.sides, names), ...scoreLines] : [];
    case 'finished':
      return [
        ...(match.result ? resultLines(match.result, match.sides, names) : []),
        match.winner ? `Match over. ${names[match.winner]} wins.${score ? ` ${overDetail(match)}.` : ''}` : `Match over. ${overDetail(match)}, so nobody wins.`,
        ...[streakText(match)].filter((line) => line !== null).map((line) => `${line}.`),
        ...(match.endsAt === null ? [] : [`Joining reopens in ${left}.`]),
      ];
  }
}

/**
 * The streamer's pick, in a match of one chat against the streamer. The pick is private until the reveal, and
 * this page may be on stream, so nothing here says which hand was picked: no pressed button, no focus left on
 * it, no text. The page does not keep the hand at all, only "picked", which it asks the server for, so a
 * reload shows the same.
 */
function Pick({ canPick, onError }: { canPick: boolean; onError: (error: string) => void }) {
  const [isPicked, setIsPicked] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!canPick) return;
    let isStopped = false;
    void post<{ picked: boolean }>('picked').then((answer) => {
      if (!isStopped && answer.data?.picked) setIsPicked(true);
    });
    return () => {
      isStopped = true;
      setIsPicked(false);
    };
  }, [canPick]);

  const pick = async (hand: Hand): Promise<void> => {
    // Focus leaves the button at once and goes to the line above all three, so no focus ring marks the hand.
    status.current?.focus();
    onError('');
    const answer = await post('pick', { hand });
    if (answer.error) return onError(answer.error);
    setIsPicked(true);
  };

  const said = !canPick
    ? 'You pick here while the vote is open.'
    : isPicked
      ? 'Picked. You can change it until the lock ends.'
      : 'No pick yet. If there is none when the lock ends, the house picks at random.';
  return (
    <>
      <h2>Your pick</h2>
      <p>This match is against you. Your pick is private until the reveal, like the votes: this page never shows which hand you picked.</p>
      <p ref={status} tabIndex={-1} role="status" className="rps-pick-status">{said}</p>
      <p>
        {HANDS.map((hand) => <button key={hand} type="button" className="rps-pick" disabled={!canPick} onClick={() => void pick(hand)}>{hand}</button>)}
      </p>
    </>
  );
}

function App() {
  const { state, isLive, now } = useLive();
  const [error, setError] = useState('');
  // Not saved: every load starts with the kind of match decided by the connected chats.
  const [versus, setVersus] = useState<string>(VERSUS[0][0]);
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
      pointsToWin: Number(form.get('pointsToWin')),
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
  const names: Names = sideNames(state);
  const isAgainstStreamer = state.sides.includes(STREAMER);
  // Fake chatters stand in for the chats of the match that is on, or for either chat when none is.
  const fakeSides: Side[] = phase === 'idle' ? CHATS : chatsOf(state);
  const connected = CHATS.filter((chat) => state.chats.some(({ platform, status }) => platform === chat && status === 'connected'));
  const chatNames: Names = sideNames({ phase, sides: CHATS, result: null });
  // A chat that is set up and not connected: the streamer should know before a match, and during one.
  const troubled = state.chats.filter(({ platform, status }) => platform in chatNames && status === 'error');
  return (
    <main>
      <h1>streamDaddy: rock paper scissors</h1>
      <p role="status">{isLive ? 'Live' : 'Connection lost. Reconnecting…'}</p>

      <h2>Match</h2>
      <div id="match" role="status">
        {matchLines(state, left).map((line) => <p key={line}>{line}</p>)}
      </div>
      <p>
        <button type="button" disabled={phase !== 'idle' && phase !== 'finished'} onClick={() => void act('open', { versus })}>{phase === 'finished' ? 'Rematch' : 'Open match'}</button>{' '}
        <button type="button" disabled={phase !== 'joining'} onClick={() => void act('start')}>Start now</button>{' '}
        <button type="button" disabled={phase === 'idle'} onClick={() => void act('end')}>End match</button>
      </p>
      <p>
        <label>Kind of match{' '}
          <select value={versus} onChange={(event) => setVersus(event.target.value)}>
            {VERSUS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
      </p>
      <p>
        Connected chats: {connected.length ? connected.map((chat) => chatNames[chat]).join(', ') : 'none'}.
        With one chat connected when the match opens, that chat plays against you. With both, or none, the two chats play each other.
        The kind is fixed for the whole match.
      </p>
      {troubled.map(({ platform, detail }) => <p key={platform} role="status">{chatNames[platform]} is not connected: {detail ?? 'no reason given.'}</p>)}
      {state.youtubeNote && <p>{state.youtubeNote}</p>}
      {state.youtubeWarning && <p role="alert"><strong>Warning: {state.youtubeWarning}</strong></p>}
      <p role="alert">{error}</p>

      {/* A round played again because a chat dropped goes from the lock straight to a vote, with no pick. The key forgets "picked". */}
      {isAgainstStreamer && <Pick key={state.notice ?? ''} canPick={phase === 'vote' || phase === 'lock'} onError={setError} />}

      <h2>What viewers see</h2>
      <p>
        The overlay, as it is on stream now. In OBS the pages are the same addresses as for Trapdoors:{' '}
        <code>{location.origin}/full</code> at 1920 by 1080 and <code>{location.origin}/overlay</code> at 400 by 300.
      </p>
      <div className="rps-preview"><Stage match={state} now={now} view="overlay" /></div>

      <h2>The split</h2>
      <p>Votes are private until the reveal. If this page can be seen on stream, keep the split hidden: it tells the other chat what to throw.</p>
      {isAgainstStreamer && <p>You are playing this match. The split shows you what the chat is throwing. It never shows your pick.</p>}
      <p><button type="button" aria-pressed={isSplitShown} onClick={() => setIsSplitShown((shown) => !shown)}>{isSplitShown ? 'Hide the split' : 'Show the split'}</button></p>
      {isSplitShown && (
        <div role="status">
          {split
            ? chatsOf(state).map((side) => <p key={side}>{names[side]}: {votesText(split[side] ?? { rock: 0, paper: 0, scissors: 0 })}.</p>)
            : <p>Asking…</p>}
        </div>
      )}

      <h2>Fake chatters</h2>
      <p>
        {fakeSides.map((side) => (
          <button key={side} type="button" onClick={() => void act('sim-join', { count: FAKES_PER_PRESS, side })}>
            Add {FAKES_PER_PRESS} to {sideNames({ phase, sides: [side], result: null })[side]}
          </button>
        ))}{' '}
        <button type="button" onClick={() => void act('sim-vote')}>Fake votes</button>
      </p>
      <form onSubmit={say}>
        <label>Name <input name="name" maxLength={60} defaultValue="Tester" /></label>{' '}
        <label>Side <select name="side">{fakeSides.map((side) => <option key={side} value={side}>{sideNames({ phase, sides: [side], result: null })[side]}</option>)}</select></label>{' '}
        <label>Message <input name="text" maxLength={200} defaultValue="!join" /></label>{' '}
        <button type="submit">Say it</button>
      </form>

      <h2>Settings</h2>
      {/* The key resets the form when the saved settings change, and only then. */}
      <form key={JSON.stringify(settings)} onSubmit={saveSettings}>
        <label>Join countdown, seconds <input name="joinSeconds" type="number" min={5} max={600} defaultValue={settings.joinSeconds} /></label>{' '}
        <label>Vote time, seconds <input name="voteSeconds" type="number" min={10} max={60} defaultValue={settings.voteSeconds} /></label>{' '}
        <label>Grace for stream delay, seconds <input name="graceSeconds" type="number" min={0} max={30} defaultValue={settings.graceSeconds} /></label>{' '}
        <label>Points to win, from the next match{' '}
          <select name="pointsToWin" defaultValue={settings.pointsToWin}>
            <option value={1}>1 (one round)</option>
            <option value={2}>2 (best of three)</option>
            <option value={3}>3 (best of five)</option>
          </select>
        </label>{' '}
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
