// The cards both dashboards have: which real chats play, the settings form, the OBS addresses and the fake chatters.
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Card, Check, ErrorLine, Hint, Row, Warning } from './components';
import { useAction } from './control';
import type { PublicState } from './live';
import { realChatsLine } from './words.js';

/** Says which real chats are in the round or match, and says plainly when there are none. */
export function RealChats({ state, word }: { state: PublicState; word: 'round' | 'match' }) {
  const { hasReal, text } = realChatsLine(state, word);
  return hasReal ? <p role="status">{text}</p> : <Warning>{text}</Warning>;
}

interface SettingsCardProps {
  title: string;
  /** The saved settings. The fields are filled again when these change, and only then. */
  settings: { auto: boolean };
  /** Left out when the switch for auto is somewhere else on the page. */
  autoLabel?: string;
  /** The other settings: every field is a whole number, named as the server names it. */
  children: ReactNode;
  hint: ReactNode;
}

export function SettingsCard({ title, settings, autoLabel, children, hint }: SettingsCardProps) {
  const { act, error } = useAction();
  const [isSaved, setIsSaved] = useState(false);
  const saved = JSON.stringify(settings);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSaved(false);
    const { auto, ...numbers } = Object.fromEntries(new FormData(event.currentTarget));
    const { error: refused } = await act('settings', { ...Object.fromEntries(Object.entries(numbers).map(([name, value]) => [name, Number(value)])), ...(autoLabel && { auto: auto === 'on' }) });
    // A refused value stays in the form so it can be corrected; the server kept the old settings.
    if (!refused) setIsSaved(true);
  };
  return (
    <Card title={title}>
      <form onSubmit={(event) => void save(event)} onChange={() => setIsSaved(false)}>
        <div key={saved} className="ui-row">{children}</div>
        <Row>
          {autoLabel && <Check key={saved} name="auto" label={autoLabel} defaultChecked={settings.auto} />}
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
