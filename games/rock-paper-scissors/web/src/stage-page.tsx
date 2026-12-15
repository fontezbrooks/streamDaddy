// The page OBS shows: the full view at /full and the small overlay at /overlay. It has no control token and
// reads only the public event stream. Names come from strangers; React writes them as plain text.
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Stage } from './Stage';
import { useLive } from './live';

const view = location.pathname === '/overlay' ? 'overlay' : 'full';

function StagePage() {
  const { state, now } = useLive();
  const otherGame = state !== null && state.game !== 'rps';
  useEffect(() => {
    // The Game setting picked the other game. The server answers this address with that game's page, so load it.
    if (otherGame) location.reload();
  }, [otherGame]);
  if (!state || state.game !== 'rps') return null;
  return <Stage match={state} now={now} view={view} />;
}

document.body.classList.add(`rps-page-${view}`);
const root = document.getElementById('root');
if (root) createRoot(root).render(<StrictMode><StagePage /></StrictMode>);
