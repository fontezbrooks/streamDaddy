// The cards both dashboards have: which real chats play, the settings form, the OBS addresses and the fake chatters.
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Card, Check, ErrorLine, Hint, Row, Warning } from './components.tsx';
import { useAction, type Action } from './control.ts';
import { realChatsLine } from './words.ts';
import type { PublicState } from '../messages.ts';

/** Says which real chats are in the round or match, and says plainly when there are none. */
export function RealChats({ state, word }: { state: PublicState; word: 'round' | 'match' }) {
  const { hasReal, text } = realChatsLine(state, word);
  return hasReal ? <p role="status">{text}</p> : <Warning>{text}</Warning>;
}

/** The switch for auto, under the buttons of the round or match. It shows what the server has, so it goes off by itself when End switches it off. */
export function AutoSwitch({ label, isOn, act }: { label: string; isOn: boolean; act: Action['act'] }) {
  return <Check label={label} checked={isOn} onChange={(event) => void act('settings', { auto: event.target.checked })} />;
}

interface SettingsCardProps {
  title: string;
  /** The saved settings. The fields are filled again when these change, and only then. Auto is not one of the fields. */
  settings: { auto: boolean };
  /** The other settings: every field is a whole number, named as the server names it. */
  children: ReactNode;
  hint: ReactNode;
}

export function SettingsCard({ title, settings, children, hint }: SettingsCardProps) {
  const { act, error } = useAction();
  const [isSaved, setIsSaved] = useState(false);
  const saved = JSON.stringify({ ...settings, auto: undefined });

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSaved(false);
    const { error: refused } = await act('settings', Object.fromEntries([...new FormData(event.currentTarget)].map(([name, value]) => [name, Number(value)])));
    // A refused value stays in the form so it can be corrected; the server kept the old settings.
    if (!refused) setIsSaved(true);
  };
  return (
    <Card title={title}>
      <form onSubmit={(event) => void save(event)} onChange={() => setIsSaved(false)}>
        <div key={saved} className="ui-row">{children}</div>
        <Row>
          <Button type="submit">Save settings</Button>
          <span role="status" className="ui-hint">{isSaved ? 'Saved.' : ''}</span>
        </Row>
      </form>
      <ErrorLine>{error}</ErrorLine>
      <Hint>{hint}</Hint>
    </Card>
  );
}

export function ObsCard() {
  const views = [['Full view (1920×1080)', '/full'], ['Overlay (400×300, transparent)', '/overlay']];
  return (
    <Card title="OBS browser sources">
      <ul>
        {views.map(([name, path]) => <li key={path}>{name}: <a href={path} target="_blank" rel="noopener"><code>{location.origin}{path}</code></a></li>)}
      </ul>
      <Hint>The same two addresses for both games. They show the selected game.</Hint>
    </Card>
  );
}

/** The fake chatters, at the bottom of both dashboards. */
export function TestingCard({ hint, children }: { hint: string; children: ReactNode }) {
  return <Card title="For testing: fake chatters"><Hint>{hint}</Hint>{children}</Card>;
}
