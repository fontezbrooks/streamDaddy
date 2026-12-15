// The page OBS shows: the full view at /full and the small overlay at /overlay. It has no control token and
// reads only the public event stream. Names come from strangers; React writes them as plain text.
import { useEffect } from 'react';
import { useLive } from '../../../../shared/ui/live';
import { render } from '../../../../shared/ui/render';
import { Stage } from './Stage';
import type { ServerState } from './live';

const view = location.pathname === '/overlay' ? 'overlay' : 'full';

function StagePage() {
  const { state, now } = useLive<ServerState>();
  const otherGame = state !== null && state.game !== 'rps';
  useEffect(() => {
    // The Game setting picked the other game. The server answers this address with that game's page, so load it.
    if (otherGame) location.reload();
  }, [otherGame]);
  if (!state || state.game !== 'rps') return null;
  return <Stage match={state} now={now} view={view} />;
}

document.body.classList.add(`rps-page-${view}`);
render(<StagePage />);
