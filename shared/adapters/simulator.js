/**
 * Every chat adapter has this shape. Adapters only turn platform messages into
 * ChatMessage objects; the game decides what a message means.
 *
 * @typedef {{platform: string, userId: string, displayName: string, text: string}} ChatMessage
 *   The simulator's messages also carry `side` when a side was given: the platform a fake chatter stands in for.
 * @typedef {{status: 'off' | 'connecting' | 'connected' | 'error', detail?: string}} ChatStatus
 * @typedef {object} ChatAdapter
 * @property {string} platform
 * @property {(onMessage: (m: ChatMessage) => void, onStatus: (s: ChatStatus) => void) => void | Promise<void>} start
 * @property {() => void} stop
 * @property {(listening: boolean) => void | Promise<void>} [setListening] Optional hint: joining opened/closed.
 */

const FAKE_NAMES = ['PixelPat', 'NoodleKing', 'LagWizard', 'CozyCrab', 'TurboMoth', 'SnackGoblin', 'BeanCounter', 'MoonYeti', 'DiscoLlama', 'QuietStorm', 'WaffleBaron', 'GhostPepper'];
const FAKE_VOTES = ['!rock', '!paper', '!scissors'];
/** How many fake chatters are remembered for fake votes. */
const MAX_REMEMBERED = 100;

/**
 * Fake chatters driven from the dashboard, so the games work with no accounts.
 * @returns {ChatAdapter & {join: (count: number, side?: string) => void, vote: () => void, say: (name: string, text: string, side?: string) => void}}
 */
export function createSimulator() {
  let emit = () => {};
  let nextNumber = 0;
  /** @type {{userId: string, displayName: string, side?: string}[]} the newest fake chatters made by join() */
  let fakes = [];
  const message = ({ userId, displayName, side }, text) => ({ platform: 'sim', userId, displayName, text, ...(side && { side }) });

  return {
    platform: 'sim',
    start(onMessage, onStatus) {
      emit = onMessage;
      onStatus?.({ status: 'connected', detail: 'fake chatters from the dashboard' });
    },
    stop() { emit = () => {}; },
    join(count, side) {
      for (let i = 0; i < count; i++) {
        const number = nextNumber++;
        const lap = Math.floor(number / FAKE_NAMES.length);
        const fake = { userId: `fake-${number}`, displayName: FAKE_NAMES[number % FAKE_NAMES.length] + (lap || ''), side };
        fakes = [...fakes, fake].slice(-MAX_REMEMBERED);
        emit(message(fake, '!join'));
      }
    },
    /** Every remembered fake chatter types a hand, picked at random. */
    vote() {
      for (const fake of fakes) emit(message(fake, FAKE_VOTES[Math.floor(Math.random() * FAKE_VOTES.length)]));
    },
    say(name, text, side) {
      emit(message({ userId: name.toLowerCase(), displayName: name, side }, text));
    },
  };
}
