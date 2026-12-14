/**
 * Every chat adapter has this shape. Adapters only turn platform messages into
 * ChatMessage objects; the game decides what a message means.
 *
 * @typedef {{platform: string, userId: string, displayName: string, text: string}} ChatMessage
 * @typedef {{status: 'off' | 'connecting' | 'connected' | 'error', detail?: string}} ChatStatus
 * @typedef {object} ChatAdapter
 * @property {string} platform
 * @property {(onMessage: (m: ChatMessage) => void, onStatus: (s: ChatStatus) => void) => void | Promise<void>} start
 * @property {() => void} stop
 * @property {(listening: boolean) => void | Promise<void>} [setListening] Optional hint: joining opened/closed.
 */

const FAKE_NAMES = ['PixelPat', 'NoodleKing', 'LagWizard', 'CozyCrab', 'TurboMoth', 'SnackGoblin', 'BeanCounter', 'MoonYeti', 'DiscoLlama', 'QuietStorm', 'WaffleBaron', 'GhostPepper'];

/**
 * Fake chatters driven from the dashboard, so the game works with no accounts.
 * @returns {ChatAdapter & {join: (count: number) => void, say: (name: string, text: string) => void}}
 */
export function createSimulator() {
  let emit = () => {};
  let nextNumber = 0;

  return {
    platform: 'sim',
    start(onMessage, onStatus) {
      emit = onMessage;
      onStatus?.({ status: 'connected', detail: 'fake chatters from the dashboard' });
    },
    stop() { emit = () => {}; },
    join(count) {
      for (let i = 0; i < count; i++) {
        const number = nextNumber++;
        const lap = Math.floor(number / FAKE_NAMES.length);
        const displayName = FAKE_NAMES[number % FAKE_NAMES.length] + (lap || '');
        emit({ platform: 'sim', userId: `fake-${number}`, displayName, text: '!join' });
      }
    },
    say(name, text) {
      emit({ platform: 'sim', userId: name.toLowerCase(), displayName: name, text });
    },
  };
}
