// Choosing a game. When a round or match is on in the other one, the page asks before it ends it.
import { useEffect, useRef, useState } from 'react';
import { Button, Card, ErrorLine, Row, Warning } from './components.tsx';
import { useAction } from './control.ts';
import { GAMES } from './games.ts';
import type { PublicState } from '../messages.ts';
import type { GameName } from '../types.ts';

interface Choice {
  /** Selects the game and opens its dashboard, or asks first. */
  choose: (name: GameName) => void;
  /** The game that waits for an answer. */
  asking: GameName | null;
  answer: (isYes: boolean) => void;
  error: string;
}

export function useChooseGame(state: PublicState): Choice {
  const { act, error } = useAction();
  const [asking, setAsking] = useState<GameName | null>(null);
  const askedFrom = useRef<HTMLElement | null>(null);

  const open = (name: GameName) => {
    if (location.pathname !== GAMES[name].path) location.assign(GAMES[name].path);
  };
  const select = async (name: GameName, end: boolean) => {
    const { error: refused } = await act('settings', { game: name, end });
    if (!refused) open(name);
  };
  return {
    error,
    asking: asking === state.game ? null : asking,
    choose(name) {
      if (name === state.game) return open(name);
      if (!state.isOn) return void select(name, false);
      askedFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setAsking(name);
    },
    answer(isYes) {
      if (isYes && asking) void select(asking, true);
      else askedFrom.current?.focus();
      setAsking(null);
    },
  };
}

/** The question, on the page. Nothing is ended until the streamer says so. */
export function AskFirst({ state, choice }: { state: PublicState; choice: Choice }) {
  const { asking, answer, error } = choice;
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asking) keep.current?.focus();
  }, [asking]);
  const on = GAMES[state.game];
  return (
    <>
      {asking && (
        <div className="ui-ask" role="group" aria-label={`End the ${on.word}?`}>
          <Warning>A {on.word} of {on.title} is on. Opening {GAMES[asking].title} ends it, with no winner.</Warning>
          <Row>
            <Button ref={keep} onClick={() => answer(false)}>Keep the {on.word}</Button>
            <Button kind="danger" onClick={() => answer(true)}>End the {on.word} and open {GAMES[asking].title}</Button>
          </Row>
        </div>
      )}
      <ErrorLine>{error}</ErrorLine>
    </>
  );
}

/** What a dashboard shows while the other game is selected. */
export function OtherGameCard({ game, state }: { game: GameName; state: PublicState }) {
  const choice = useChooseGame(state);
  return (
    <Card title={`${GAMES[game].title} is switched off`}>
      <p>{GAMES[state.game].title} is the selected game: it hears chat and is shown on stream. <a href={GAMES[state.game].path}>Open its dashboard</a>, or switch.</p>
      <Row><Button kind="primary" onClick={() => choice.choose(game)}>Switch to {GAMES[game].title}</Button></Row>
      <AskFirst state={state} choice={choice} />
    </Card>
  );
}
