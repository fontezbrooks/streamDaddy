// What every game's rules need: cleaning chat names, checking a chat message, checking settings.

const MAX_NAME_LENGTH = 24;
export const MAX_TEXT_LENGTH = 200;
export const MAX_ID_LENGTH = 80;
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}]/gu;

/** @typedef {{platform: string, userId: string, displayName: string, text: string}} ChatMessage */

/**
 * Chat names are untrusted: strip control/format characters, trim, limit length.
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeName(raw) {
  const clean = String(raw ?? '').replace(INVISIBLE_CHARS, '').trim();
  return [...clean].slice(0, MAX_NAME_LENGTH).join('').trim() || 'anon';
}

/**
 * @param {unknown} message
 * @returns {message is ChatMessage}
 */
export function isChatMessage(message) {
  if (!message || typeof message !== 'object') return false;
  const { platform, userId, text } = /** @type {Record<string, unknown>} */ (message);
  return typeof platform === 'string' && platform !== '' && typeof userId === 'string' && userId !== '' && typeof text === 'string';
}

export const refuse = (error) => ({ ok: false, error });
export const OK = Object.freeze({ ok: true });
export const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/**
 * Settings come from the dashboard, a file and the environment: all untrusted.
 * @param {Record<string, (value: unknown) => string | null>} errors for each setting, what is wrong with a value, or null
 * @returns {(input: unknown) => {ok: true, settings: object} | {ok: false, error: string}} checks some or all of the settings
 */
export function settingsChecker(errors) {
  return (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return refuse('Settings must be given as named values.');
    for (const [name, value] of Object.entries(input)) {
      if (!Object.hasOwn(errors, name)) return refuse(`There is no setting called "${name.slice(0, 40)}".`);
      const error = errors[name](value);
      if (error) return refuse(error);
    }
    return { ok: true, settings: { ...input } };
  };
}
