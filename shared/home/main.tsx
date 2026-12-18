// The home page: choose a game, and connect the chats both games use.
import type { ReactNode } from 'react';
import { Hand } from '../../games/rock-paper-scissors/web/src/Hand.tsx';
import '../../games/rock-paper-scissors/web/src/stage.css';
import { AskFirst, useChooseGame } from '../ui/ChooseGame.tsx';
import { ObsCard } from '../ui/cards.tsx';
import { Button, Page, PlayerChip } from '../ui/components.tsx';
import { Connections } from '../ui/Connections.tsx';
import { GAMES } from '../ui/games.ts';
import { useLive } from '../ui/live.ts';
import { render } from '../ui/render.tsx';
import type { PublicState } from '../messages.ts';
import type { GameName } from '../types.ts';
import './home.css';

/** The end of a Trapdoors round, as its full view shows it. */
const PLAYERS = [
  ['PixelPat', 'twitch', 'out'], ['CozyCrab', 'youtube', 'out'], ['LagWizard', 'twitch', 'out'],
  ['TurboMoth', 'youtube', 'out'], ['MoonYeti', 'twitch', 'winner'], ['BeanCounter', 'youtube', 'out'],
] as const;

const PICTURES: Record<GameName, ReactNode> = {
  trapdoors: <ul className="home-players">{PLAYERS.map(([name, platform, state]) => <PlayerChip key={name} name={name} platform={platform} state={state} />)}</ul>,
  rps: (
    <div className="home-hands">
      <span className="home-twitch"><Hand hand="scissors" isMirrored={false} label="scissors" /></span>
      <span className="home-youtube"><Hand hand="paper" isMirrored label="paper" /></span>
    </div>
  ),
};

function Games({ state }: { state: PublicState }) {
  const choice = useChooseGame(state);
  return (
    <section aria-labelledby="games-title">
      <h2 id="games-title" className="ui-section-title">Choose a game</h2>
      <div className="ui-games">
        {Object.values(GAMES).map(({ name, title, line, word }) => (
          <div key={name} className="ui-game">
            <div className="ui-game-picture" aria-hidden="true">{PICTURES[name]}</div>
            <h3>{title}</h3>
            <p>{line}</p>
            {name === state.game && <p className="ui-hint">{state.isOn ? `A ${word} is on now.` : 'Shown on stream now.'}</p>}
            <Button kind="primary" onClick={() => choice.choose(name)}>Play {title}</Button>
          </div>
        ))}
      </div>
      <AskFirst state={state} choice={choice} />
    </section>
  );
}

function Home() {
  const { state, isLive } = useLive();
  return (
    <Page isLive={isLive} isLoaded={state !== null}>
      {state && (
        <>
          <Games state={state} />
          <Connections state={state} />
          <ObsCard />
        </>
      )}
    </Page>
  );
}

render(<Home />);
