// The streamer pastes the link of their live stream; the game needs the video id in it.
import { entryOf } from './read.ts';
import type { Refusal } from './types.ts';

const VIDEO_ID = /^[\w-]{11}$/;
const MAX_LINK_LENGTH = 2_000;
const CHANNEL_PATH = /^\/(@[^/]+|(c|channel|user)\/[^/]+)/;
/** Where the id is in the path: youtu.be/<id>, and these folders on youtube.com and studio.youtube.com. */
const ID_IN_PATH: Readonly<Record<string, RegExp>> = {
  'youtu.be': /^\/([^/]+)\/?$/,
  'youtube.com': /^\/(?:live|embed|shorts)\/([^/]+)\/?$/,
  'studio.youtube.com': /^\/video\/([^/]+)(?:\/|$)/,
};
const ID_IN_QUERY = /^\/(watch|live_chat)\/?$/;

const WHAT_TO_PASTE = 'Paste the link of your live stream, such as https://www.youtube.com/watch?v=… or https://youtu.be/…';
const ONLY_A_CHANNEL = 'That link is for a channel, so it does not say which stream. Open the live stream on YouTube, press Share and paste that link.';

const refuse = (error: string): Refusal => ({ ok: false, error });

export const isVideoId = (value: unknown): value is string => typeof value === 'string' && VIDEO_ID.test(value);

function urlOf(text: string): URL | null {
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** @param link what the streamer pasted: a link, with or without https://, or a bare video id */
export function parseYouTubeLink(link: unknown): { ok: true; videoId: string } | Refusal {
  if (typeof link !== 'string' || link.length > MAX_LINK_LENGTH) return refuse(WHAT_TO_PASTE);
  const text = link.trim();
  if (isVideoId(text)) return { ok: true, videoId: text };
  const url = urlOf(text);
  if (!url) return refuse(WHAT_TO_PASTE);
  const host = url.hostname.replace(/^(www|m)\./, '');
  const idInPath = entryOf(ID_IN_PATH, host);
  if (!idInPath) return refuse(WHAT_TO_PASTE);
  const isOnYouTube = host === 'youtube.com' && ID_IN_QUERY.test(url.pathname);
  const videoId = isOnYouTube ? url.searchParams.get('v') : idInPath.exec(url.pathname)?.[1];
  if (isVideoId(videoId)) return { ok: true, videoId };
  return refuse(host !== 'youtu.be' && CHANNEL_PATH.test(url.pathname) ? ONLY_A_CHANNEL : WHAT_TO_PASTE);
}
