// The Trapdoors dashboard. Everything shown comes from the public event stream; the buttons send control actions.
import { OtherGameCard } from '../../../../shared/ui/ChooseGame.tsx';
import { AutoSwitch, ObsCard, RealChats, SettingsCard, TestingCard } from '../../../../shared/ui/cards.tsx';
import { Button, Card, ErrorLine, Field, Hint, Page, PlayerChip, Row, StatusLine, Timer } from '../../../../shared/ui/components.tsx';
import { Connections } from '../../../../shared/ui/Connections.tsx';
import { useAction } from '../../../../shared/ui/control.ts';
import { GAMES } from '../../../../shared/ui/games.ts';
import { useLive } from '../../../../shared/ui/live.ts';
import { render } from '../../../../shared/ui/render.tsx';
import { PLATFORM_NAMES } from '../../../../shared/ui/words.ts';
import type { StateOf } from '../../../../shared/messages.ts';
import type { Player, Settings } from '../../types.ts';
import { MIN_PLAYERS, phaseText, timerText } from './view.ts';

function RoundCard({ state, now }: { state: StateOf<'trapdoors'>; now: number }) {
  const { act, error } = useAction();
  const { phase, players, lastWinner } = state;
  return (
    <Card title="Round">
      <StatusLine>{phaseText(state)}</StatusLine>
      <Timer>{timerText(state, now)}</Timer>
      <Row>
        <Button kind="primary" disabled={phase === 'running' || phase === 'joining'} onClick={() => void act('open')}>Open round</Button>
        <Button disabled={phase !== 'joining' || players.length < MIN_PLAYERS} onClick={() => void act('start')}>Start now</Button>
        <Button kind="danger" disabled={phase === 'idle'} onClick={() => void act('end')}>End round</Button>
      </Row>
      <AutoSwitch label="Auto rounds: after a round, open the next one by itself" isOn={state.settings.auto} act={act} />
      <ErrorLine>{error}</ErrorLine>
      <RealChats state={state} word="round" />
      <p>Last winner: <strong>{lastWinner ? `${lastWinner.name} (${PLATFORM_NAMES[lastWinner.platform] ?? lastWinner.platform})` : 'none yet'}</strong></p>
      <Hint>Open round opens joining and starts the countdown. The round starts when the countdown ends or the player limit is reached, whichever is first. End round stops the countdown or the round and switches auto off.</Hint>
    </Card>
  );
}

function Settings({ settings }: { settings: Settings }) {
  return (
    <SettingsCard
      title="Round settings" settings={settings}
      hint="The player limit applies at once. The countdown and the round length apply from the next countdown and the next round. Small rounds finish sooner than the longest round: 30 seconds plus 3 seconds a player, at least a minute. Settings are kept when the game restarts."
    >
      <Field label="Join countdown (seconds)" name="joinSeconds" type="number" min={5} max={600} required defaultValue={settings.joinSeconds} />
      <Field label="Longest round (seconds)" name="roundSeconds" type="number" min={10} max={3600} required defaultValue={settings.roundSeconds} />
      <Field label="Player limit (0 = no limit)" name="maxPlayers" type="number" min={0} max={1000} required defaultValue={settings.maxPlayers} />
    </SettingsCard>
  );
}

function Players({ players, limit }: { players: readonly Player[]; limit: number }) {
  return (
    <Card title={`Players (${players.length} in, ${limit ? `the round starts at ${limit}` : 'no limit'})`}>
      {players.length === 0 && <Hint>Nobody yet.</Hint>}
      <ul className="ui-players">{players.map(({ id, name, platform, out }) => <PlayerChip key={id} name={name} platform={platform} state={out ? 'out' : ''} />)}</ul>
    </Card>
  );
}

function Testing() {
  const { act, error } = useAction();
  return (
    <TestingCard hint="For trying the game with no accounts. They only count while joining is open.">
      <form onSubmit={(event) => { event.preventDefault(); void act('sim-join', { count: Number(new FormData(event.currentTarget).get('count')) }); }}>
        <Row>
          <Field label="How many" name="count" type="number" min={1} max={50} required defaultValue={8} />
          <Button type="submit">Add fake chatters</Button>
        </Row>
      </form>
      <form onSubmit={(event) => { event.preventDefault(); void act('sim-say', Object.fromEntries(new FormData(event.currentTarget))); }}>
        <Row>
          <Field label="Name" name="name" maxLength={60} defaultValue="Tester" />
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
  return (
    <Page game={GAMES.trapdoors.title} isLive={isLive} isLoaded={state !== null}>
      {state?.game === 'rps' && <OtherGameCard game="trapdoors" state={state} />}
      {state?.game === 'trapdoors' && <RoundCard state={state} now={now} />}
      {state && <Connections state={state} />}
      {state?.game === 'trapdoors' && (
        <>
          <Settings settings={state.settings} />
          <Players players={state.players} limit={state.settings.maxPlayers} />
          <ObsCard />
          <Testing />
        </>
      )}
    </Page>
  );
}

render(<Dashboard />);
