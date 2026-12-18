import { expected } from '../read.ts';
import type { ChatAdapter, ChatMessage, ChatStatus } from '../types.ts';

const FAKE_NAMES = ['PixelPat', 'NoodleKing', 'LagWizard', 'CozyCrab', 'TurboMoth', 'SnackGoblin', 'BeanCounter', 'MoonYeti', 'DiscoLlama', 'QuietStorm', 'WaffleBaron', 'GhostPepper'];
const FAKE_VOTES = ['!rock', '!paper', '!scissors'];
/** How many fake chatters are remembered for fake votes. */
const MAX_REMEMBERED = 100;

interface FakeChatter { userId: string; displayName: string; side: string | undefined }

export interface Simulator extends ChatAdapter {
  start(onMessage: (message: ChatMessage) => void, onStatus?: (status: ChatStatus) => void): void;
  join(count: number, side?: string): void;
  vote(): void;
  say(name: string, text: string, side?: string): void;
}

/** Fake chatters driven from the dashboard, so the games work with no accounts. */
export function createSimulator(): Simulator {
  let emit: (message: ChatMessage) => void = () => {};
  let nextNumber = 0;
  /** The newest fake chatters made by join(). */
  let fakes: readonly FakeChatter[] = [];
  const message = ({ userId, displayName, side }: FakeChatter, text: string): ChatMessage => ({ platform: 'sim', userId, displayName, text, ...(side && { side }) });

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
        const fake = { userId: `fake-${number}`, displayName: `${FAKE_NAMES[number % FAKE_NAMES.length]}${lap || ''}`, side };
        fakes = [...fakes, fake].slice(-MAX_REMEMBERED);
        emit(message(fake, '!join'));
      }
    },
    /** Every remembered fake chatter types a hand, picked at random. */
    vote() {
      for (const fake of fakes) emit(message(fake, expected(FAKE_VOTES[Math.floor(Math.random() * FAKE_VOTES.length)], 'a vote')));
    },
    say(name, text, side) {
      emit(message({ userId: name.toLowerCase(), displayName: name, side }, text));
    },
  };
}
