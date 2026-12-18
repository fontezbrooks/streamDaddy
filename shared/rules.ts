// What every game's rules need: cleaning chat names, checking a chat message, checking settings.
import { at } from './read.ts';
import type { ChatMessage, Refusal } from './types.ts';

const MAX_NAME_LENGTH = 24;
export const MAX_TEXT_LENGTH = 200;
export const MAX_ID_LENGTH = 80;
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}]/gu;

/** Chat names are untrusted: strip control/format characters, trim, limit length. */
export function sanitizeName(raw: unknown): string {
  const clean = String(raw ?? '').replace(INVISIBLE_CHARS, '').trim();
  return [...clean].slice(0, MAX_NAME_LENGTH).join('').trim() || 'anon';
}

export function isChatMessage(message: unknown): message is ChatMessage {
  const [platform, userId, text] = [at(message, 'platform'), at(message, 'userId'), at(message, 'text')];
  return typeof platform === 'string' && platform !== '' && typeof userId === 'string' && userId !== '' && typeof text === 'string';
}

export const refuse = (error: string): Refusal => ({ ok: false, error });
export const OK = Object.freeze({ ok: true });
export const whole = (value: unknown, min: number, max: number): boolean => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const isNameIn = <Table extends object>(table: Table, name: PropertyKey): name is keyof Table => Object.hasOwn(table, name);

/** For each setting, what is wrong with a value, or null. */
export type SettingErrors<Settings> = { readonly [Name in keyof Settings]: (value: unknown) => string | null };

/**
 * Settings come from the dashboard, a file and the environment: all untrusted.
 * @returns checks some or all of the settings
 */
export function settingsChecker<Settings extends object>(errors: SettingErrors<Settings>): (input: unknown) => { ok: true; settings: Partial<Settings> } | Refusal {
  return (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return refuse('Settings must be given as named values.');
    for (const [name, value] of Object.entries(input)) {
      if (!isNameIn(errors, name)) return refuse(`There is no setting called "${name.slice(0, 40)}".`);
      const error = errors[name](value);
      if (error) return refuse(error);
    }
    return { ok: true, settings: { ...input } };
  };
}
