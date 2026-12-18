// The rock paper scissors dashboard. Everything shown comes from the public event stream, so this page
// cannot know the split before the reveal, with one exception: after Show the split is clicked it asks the
// server for the split, a request that needs the control token. In a match against the streamer the pick is
// sent from here and never shown back: the page keeps "picked" and not the hand. Names come from strangers;
// React writes them as plain text.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { OtherGameCard } from '../../../../shared/ui/ChooseGame.tsx';
import { AutoSwitch, ObsCard, RealChats, SettingsCard, TestingCard } from '../../../../shared/ui/cards.tsx';
import { Button, Card, ErrorLine, Field, Hint, Page, Row, Select, StatusLine } from '../../../../shared/ui/components.tsx';
import { Connections } from '../../../../shared/ui/Connections.tsx';
import { post, useAction } from '../../../../shared/ui/control.ts';
import { GAMES } from '../../../../shared/ui/games.ts';
import { useLive } from '../../../../shared/ui/live.ts';
import { repeat } from '../../../../shared/ui/requests.ts';
import { render } from '../../../../shared/ui/render.tsx';
import type { StateOf } from '../../../../shared/messages.ts';
import type { RealChat } from '../../../../shared/types.ts';
import type { Hand, PerSide, Result, Settings, Sides, Split } from '../../types.ts';
import { Stage } from './Stage.tsx';
import { CHATS, HANDS, STREAMER, clock, overDetail, scoreLine, sideNames, streakText } from './view.ts';

const WINS: Record<Hand, string> = { rock: 'Rock crushes scissors', paper: 'Paper covers rock', scissors: 'Scissors cut paper' };
const FAKES_PER_PRESS = 5;
const SPLIT_MS = 1000;
const NO_VOTES: Record<Hand, number> = { rock: 0, paper: 0, scissors: 0 };
const POINTS = [[1, '1 (one round)'], [2, '2 (best of three)'], [3, '3 (best of five)']] as const;

type Match = StateOf<'rps'>;
type Names = PerSide<string>;
const VERSUS = [
  ['auto', 'Decided by the connected chats'],
  ['chats', 'Two chats (to test with fake chatters)'],
  ['streamer', 'One chat against you (to test with fake chatters)'],
] as const;
const chatsOf = (match: Match): RealChat[] => match.sides.filter((side) => side !== STREAMER);
/** The vote needs a player in every chat of the match. */
const canStart = (match: Match): boolean => chatsOf(match).every((side) => (match.joined[side] ?? 0) > 0);
const votesText = (votes: Readonly<Record<Hand, number>>): string => HANDS.map((hand) => `${hand} ${votes[hand]}`).join(', ');

function resultLines({ hands, split, tied, outcome, house, clutch }: Result, sides: Sides, names: Names): string[] {
  const thrown = sides.map((side) => {
    const hand = hands[side];
    const votes = side === STREAMER ? undefined : split[side];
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
      const ready = canStart(match);
      const needed = isAgainstStreamer ? 'in the chat' : 'on each side';
      const [chat] = chats;
      const newestOf = (side: RealChat): readonly string[] => match.newest[side] ?? [];
      return [
        `${isAgainstStreamer ? `This match is ${chat && names[chat]} against you. ` : ''}Joining is open. Viewers type !join in chat.`,
        ready ? `The vote opens in ${left}.` : `Waiting for at least one player ${needed}: ${left}. The countdown restarts a few times, then joining closes.`,
        ...chats.map((side) => `${names[side]}: ${match.joined[side]} joined${newestOf(side).length ? `. Newest: ${newestOf(side).join(', ')}` : ''}.`),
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
        ...(match.endsAt === null ? [] : [`Next match in ${left}.`]),
      ];
  }
}

/**
 * The streamer's pick, in a match of one chat against the streamer. The pick is private until the reveal, and
 * this page may be on stream, so nothing here says which hand was picked: no pressed button, no focus left on
 * it, no text. The page does not keep the hand at all, only "picked", which it asks the server for, so a
 * reload shows the same.
 */
function Pick({ canPick }: { canPick: boolean }) {
  const { act, error } = useAction();
  const [isPicked, setIsPicked] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!canPick) return;
    let isStopped = false;
    void post('picked').then((answer) => {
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
    const { error: refused } = await act('pick', { hand });
    if (!refused) setIsPicked(true);
  };

  const said = !canPick
    ? 'You pick here while the vote is open.'
    : isPicked
      ? 'Picked. You can change it until the lock ends.'
      : 'No pick yet. If there is none when the lock ends, the house picks at random.';
  return (
    <Card title="Your pick">
      <p ref={status} tabIndex={-1} role="status" className="ui-status rps-pick-status">{said}</p>
      <Row>
        {HANDS.map((hand) => <Button key={hand} className="rps-pick" disabled={!canPick} onClick={() => void pick(hand)}>{hand}</Button>)}
      </Row>
      <ErrorLine>{error}</ErrorLine>
      <Hint>This match is against you. Your pick is private until the reveal, like the votes: this page never shows which hand you picked.</Hint>
    </Card>
  );
}

function MatchCard({ match, now }: { match: Match; now: number }) {
  const { act, error } = useAction();
  // Not saved: every load starts with the kind of match decided by the connected chats.
  const [versus, setVersus] = useState<string>(VERSUS[0][0]);
  const { phase, endsAt } = match;
  const [first, ...lines] = matchLines(match, endsAt === null ? '' : clock(endsAt - now));
  return (
    <Card title="Match">
      <div id="match" role="status">
        <p className="ui-status">{first}</p>
        {lines.map((line) => <p key={line}>{line}</p>)}
      </div>
      <Row>
        <Button kind="primary" disabled={phase !== 'idle' && phase !== 'finished'} onClick={() => void act('open', { versus })}>{phase === 'finished' ? 'Rematch' : 'Open match'}</Button>
        <Button disabled={phase !== 'joining' || !canStart(match)} onClick={() => void act('start')}>Start now</Button>
        <Button kind="danger" disabled={phase === 'idle'} onClick={() => void act('end')}>End match</Button>
      </Row>
      <AutoSwitch label="Auto rematch: after a match, open the next one by itself" isOn={match.settings.auto} act={act} />
      <ErrorLine>{error}</ErrorLine>
      <RealChats state={match} word="match" />
      <Row><Select label="Kind of match" options={VERSUS} value={versus} onChange={(event) => setVersus(event.target.value)} /></Row>
      <Hint>With one chat connected when the match opens, that chat plays against you. With both, or none, the two chats play each other. The kind is fixed for the whole match. End match stops the match and switches auto off.</Hint>
    </Card>
  );
}

function MatchSettings({ settings }: { settings: Settings }) {
  return (
    <SettingsCard
      title="Match settings" settings={settings}
      hint="The times apply from the next countdown and the next vote, the points to win from the next match. The grace is extra time after the clock, for viewers who see the stream late. Settings are kept when the game restarts."
    >
      <Field label="Join countdown (seconds)" name="joinSeconds" type="number" min={5} max={600} required defaultValue={settings.joinSeconds} />
      <Field label="Vote time (seconds)" name="voteSeconds" type="number" min={10} max={60} required defaultValue={settings.voteSeconds} />
      <Field label="Grace for stream delay (seconds)" name="graceSeconds" type="number" min={0} max={30} required defaultValue={settings.graceSeconds} />
      <Select label="Points to win" name="pointsToWin" options={POINTS} defaultValue={settings.pointsToWin} />
    </SettingsCard>
  );
}

/** The split, asked for only after Show the split was clicked, and no longer once it is hidden again. */
function SplitCard({ match }: { match: Match }) {
  const [error, setError] = useState('');
  // Never saved: every load of the dashboard starts with the split hidden.
  const [isShown, setIsShown] = useState(false);
  const [split, setSplit] = useState<Split | null>(null);
  const names: Names = sideNames(match);

  useEffect(() => {
    if (!isShown) return;
    let isStopped = false;
    const stop = repeat(async () => {
      const answer = await post('split');
      if (isStopped) return;
      setSplit(answer.data);
      setError(answer.error ?? '');
    }, SPLIT_MS);
    return () => {
      isStopped = true;
      stop();
      setSplit(null);
      setError('');
    };
  }, [isShown]);

  return (
    <Card title="The split">
      <Hint>
        Votes are private until the reveal. If this page can be seen on stream, keep the split hidden: it tells the other chat what to throw.
        {match.sides.includes(STREAMER) && ' You are playing this match. The split shows you what the chat is throwing. It never shows your pick.'}
      </Hint>
      <Row><Button aria-pressed={isShown} onClick={() => setIsShown((shown) => !shown)}>{isShown ? 'Hide the split' : 'Show the split'}</Button></Row>
      {isShown && (
        <div role="status">
          {split ? chatsOf(match).map((side) => <p key={side}>{names[side]}: {votesText(split[side] ?? NO_VOTES)}.</p>) : <p>Asking…</p>}
        </div>
      )}
      <ErrorLine>{error}</ErrorLine>
    </Card>
  );
}

function Testing({ match }: { match: Match }) {
  const { act, error } = useAction();
  // Fake chatters stand in for the chats of the match that is on, or for either chat when none is.
  const sides: readonly RealChat[] = match.phase === 'idle' ? CHATS : chatsOf(match);
  const names: Names = sideNames({ phase: match.phase, sides, result: null });
  const say = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void act('sim-say', Object.fromEntries(new FormData(event.currentTarget)));
  };
  return (
    <TestingCard hint="For trying the game with no accounts. A fake chatter is put on a side and joins while joining is open. Fake votes makes each of them type a hand.">
      <Row>
        {sides.map((side) => <Button key={side} onClick={() => void act('sim-join', { count: FAKES_PER_PRESS, side })}>Add {FAKES_PER_PRESS} to {names[side]}</Button>)}
        <Button onClick={() => void act('sim-vote')}>Fake votes</Button>
      </Row>
      <form onSubmit={say}>
        <Row>
          <Field label="Name" name="name" maxLength={60} defaultValue="Tester" />
          <Select label="Side" name="side" options={sides.map((side) => [side, names[side] ?? side] as const)} />
          <Field label="Message" name="text" maxLength={200} defaultValue="!join" />
          <Button type="submit">Send as chatter</Button>
        </Row>
      </form>
      <ErrorLine>{error}</ErrorLine>
    </TestingCard>
  );
}

function Dashboard() {
  const { state, isLive, now } = useLive();
  const match = state?.game === 'rps' ? state : null;
  return (
    <Page game={GAMES.rps.title} isLive={isLive} isLoaded={state !== null}>
      {state?.game === 'trapdoors' && <OtherGameCard game="rps" state={state} />}
      {match && <MatchCard match={match} now={now} />}
      {/* A round played again because a chat dropped goes from the lock straight to a vote, with no pick. The key forgets "picked". */}
      {match?.sides.includes(STREAMER) && <Pick key={match.notice ?? ''} canPick={match.phase === 'vote' || match.phase === 'lock'} />}
      {state && <Connections state={state} />}
      {match && (
        <>
          <MatchSettings settings={match.settings} />
          <Card title="What viewers see">
            <Hint>The overlay, as it is on stream now. It is empty between matches.</Hint>
            <div className="rps-preview"><Stage match={match} now={now} view="overlay" /></div>
          </Card>
          <SplitCard match={match} />
          <ObsCard />
          <Testing match={match} />
        </>
      )}
    </Page>
  );
}

render(<Dashboard />);
