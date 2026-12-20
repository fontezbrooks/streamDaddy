/**
 * How long a request to Twitch or YouTube may take until its whole answer is in, in milliseconds. Without it a request
 * that hangs is only ended by Node, after minutes, and nothing is tried again before that. An answer takes well under a
 * second; the rest is for a slow line. Not for what is meant to stay open: the chat connections.
 */
export const REQUEST_MS = 10_000;
