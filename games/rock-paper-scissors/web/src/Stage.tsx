// The match as viewers see it: the full view (1920×1080) and the small overlay (400×300) are this one
// component at two sizes. It is drawn from the public state alone, so it cannot know the split before the
// reveal: until then both hands are the same fist with the same pump, whatever was voted.
import { useMemo } from 'react';
import type { StateOf } from '../../../../shared/messages.ts';
import type { Side } from '../../types.ts';
import { Hand } from './Hand.tsx';
import { STREAMER, clock, clutchName, lastWinnerText, overDetail, pickNote, pump, scoreLine, shownHand, sideNames, splitText, streakText, verdict } from './view.ts';
import './stage.css';

// The two times of the fist pump, which the stylesheet takes from the page.
declare module 'react' {
  interface CSSProperties { '--rps-beat'?: string; '--rps-delay'?: string }
}

const MAX_REPLAYS = 2;
const HOW_TO_JOIN = 'Type !join in chat';
const HOW_TO_VOTE = 'Type !rock, !paper or !scissors';
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

type Props = {
  match: StateOf<'rps'>;
  /** the server's time */
  now: number;
  view: 'full' | 'overlay';
};

type SideProps = Pick<Props, 'match' | 'view'> & { side: Side };

function SideColumn({ match, view, side }: SideProps) {
  const { phase, result } = match;
  const isFull = view === 'full';
  const isRevealed = phase === 'reveal' && result !== null;
  const hand = shownHand(match, side);
  const split = isRevealed && side !== STREAMER ? result.split[side] : undefined;
  return (
    <div className={`rps-side rps-${side}`}>
      <p className="rps-name">{sideNames(match)[side]}</p>
      <div className={`rps-hand-box${hand === null ? ' rps-no-hand' : ''}`}>
        <Hand hand={hand ?? 'rock'} isMirrored={side === match.sides[1]} label={isRevealed ? hand ?? 'no vote' : 'fist'} />
      </div>
      {/* The streamer's line is the same words every round: whether there is a pick yet is as private as the pick. */}
      {isFull && !isRevealed && <p className="rps-count">{side === STREAMER ? 'Picks in secret' : `${plural(match.voters[side] ?? 0, 'vote')} in`}</p>}
      {isFull && isRevealed && (
        <div className="rps-split">
          {split && <p>{splitText(split)}</p>}
          {result.tied[side] && <p>The side was split</p>}
          {side === STREAMER && <p>{pickNote(match, side)}</p>}
        </div>
      )}
    </div>
  );
}

function Joining({ match, view, left }: Pick<Props, 'match' | 'view'> & { left: string }) {
  return (
    <>
      <h1 className="rps-headline">{HOW_TO_JOIN}</h1>
      <p className="rps-clock">{left}</p>
      <div className="rps-teams">
        {match.sides.map((side) => (
          <div key={side} className={`rps-team rps-${side}`}>
            <p className="rps-name">{sideNames(match)[side]}</p>
            <p className="rps-joined">{side === STREAMER ? 'Ready' : `${match.joined[side]} in`}</p>
            {/* A name can be there twice, so its place is part of the key. */}
            {view === 'full' && <p className="rps-newest">{match.newest[side]?.map((name, place) => <span key={`${place} ${name}`}>{name}</span>)}</p>}
          </div>
        ))}
      </div>
    </>
  );
}

function Finished({ match, view, left }: Pick<Props, 'match' | 'view'> & { left: string }) {
  const { winner, result, endsAt } = match;
  // The last round can be one the winner of the match did not win.
  const hand = winner && result?.outcome === winner ? result.hands[winner] : null;
  const streak = view === 'full' ? streakText(match) : null;
  const names = sideNames(match);
  return (
    <>
      {winner && hand && <div className="rps-hand-box"><Hand hand={hand} isMirrored={winner === match.sides[1]} label={hand} /></div>}
      <h1 className="rps-headline">{winner ? `${names[winner]} wins` : 'No winner'}</h1>
      <p className="rps-detail">{overDetail(match)}</p>
      {streak && <p className="rps-detail">{streak}</p>}
      {endsAt !== null && <p className="rps-how">Next match in {left}</p>}
    </>
  );
}

export function Stage({ match, now, view }: Props) {
  const { phase, endsAt, result, replay } = match;
  // Worked out once per lock: the pump must not restart every time the page redraws.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const beat = useMemo(() => pump(match, now), [phase, endsAt, match.graceMs]);
  // Between matches the overlay is empty. The full view says that more is coming.
  if (phase === 'idle' && view === 'overlay') return null;

  const left = endsAt === null ? '' : clock(endsAt - now);
  const pumpStyle = beat ? { '--rps-beat': `${beat.beatMs}ms`, '--rps-delay': `${beat.delayMs}ms` } : undefined;
  const said = phase === 'reveal' && result ? verdict(result, sideNames(match)) : null;
  const score = scoreLine(match);
  const clutch = clutchName(match);
  const isArena = phase === 'vote' || phase === 'lock' || phase === 'reveal';
  return (
    <div className={`rps-stage rps-${view}`} data-phase={phase} data-winner={match.winner ?? 'nobody'} style={pumpStyle}>
      <p className="rps-title">Rock paper scissors</p>
      {phase === 'idle' && <><h1 className="rps-headline">Next match soon</h1><p className="rps-detail">{lastWinnerText(match)}</p></>}
      {phase === 'joining' && <Joining match={match} view={view} left={left} />}
      {isArena && (
        <>
          <div className="rps-arena">
            <SideColumn match={match} view={view} side={match.sides[0]} />
            <div className="rps-centre">
              {view === 'full' && score && <p className="rps-score">{score}</p>}
              {view === 'full' && score && <p className="rps-round">Round {match.round}. First to {match.target}</p>}
              {phase === 'vote' && <p className="rps-clock">{left}</p>}
              {phase === 'vote' && replay > 0 && <p className="rps-detail">Draw. Replay {replay} of {MAX_REPLAYS}</p>}
              {/* The dashboard has the whole notice. Viewers only need to know why the round started again. */}
              {phase === 'vote' && match.notice && <p className="rps-detail">Replay: a chat dropped</p>}
              {phase === 'lock' && <p className="rps-headline">Locking in…</p>}
              {said && <h1 className="rps-headline">{said.headline}</h1>}
              {said && <p className="rps-detail">{said.detail}</p>}
            </div>
            <SideColumn match={match} view={view} side={match.sides[1]} />
          </div>
          {/* A stranger's name: text only, on one line, cut short when it does not fit. <bdi> keeps its direction to itself. */}
          {clutch && <p className="rps-clutch">Clutch pick: <bdi>{clutch}</bdi></p>}
          {phase === 'vote' && <p className="rps-how">{HOW_TO_VOTE}</p>}
          {phase === 'lock' && <p className="rps-how">Last votes are still counted</p>}
        </>
      )}
      {phase === 'finished' && <Finished match={match} view={view} left={left} />}
    </div>
  );
}
