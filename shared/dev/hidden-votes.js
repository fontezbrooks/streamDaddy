// A one-off test for the streamer's own channel: does Twitch keep !rock, !paper and !scissors
// out of chat and still hand them to this app? docs/hidden-votes-test.md says how to run it.
//
//   npm run test-hidden-votes
//
// Twitch holds a message that contains a public blocked term, and sends it to the app:
// https://dev.twitch.tv/docs/eventsub/reference/automod/#automod-message-hold-v2
// https://dev.twitch.tv/docs/api/reference/moderation/#add-blocked-term
//
// It has its own small sign-in, so that the extra permissions never reach the game's saved one.
// The token stays in memory. A note on disk, without any token, says which words were added, so
// the next start can remove them if this one crashes.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_TWITCH_CLIENT_ID } from '../server.ts';
import { userSettingsDir } from '../twitch-auth.ts';

const AUTH_URL = 'https://id.twitch.tv/oauth2';
const HELIX_URL = 'https://api.twitch.tv/helix';
const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';
const CHAT_EVENT = 'channel.chat.message';
const HOLD_EVENT = 'automod.message.hold';
const SCOPES = ['user:read:chat', 'moderator:manage:automod', 'moderator:manage:blocked_terms'];
const VOTES = ['!rock', '!paper', '!scissors'];
const OTHER_SPELLINGS = ['!rock*', '*!rock']; // a * is allowed only at the start or the end
const MODERATOR_BADGES = ['moderator', 'lead_moderator'];
const NOTE_NAME = 'hidden-votes-test.json';
const PAGE_SIZE = 100;
const REQUEST_MS = 10_000;
const SAME_MOMENT_MS = 60_000;
const IDLE_MS = 10 * 60_000;
const LOOK_EVERY_MS = 10;
const KEEPALIVE_GRACE_MS = 5_000;
const RECONNECT_WAIT_MS = 60_000;
const TRIES = 3;
const TIMING = { settleMs: 3_000, takeEffectMs: 5_000, arriveMs: 60_000, retryMs: 2_000, reconnectMs: 2_000 };

const simple = (text) => String(text).replace(/[^\x20-\x7e]/g, '').trim().replace(/\s+/g, ' ').toLowerCase(); // some chat add-ons append invisible characters
const isSame = (a, b) => simple(a) === simple(b);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const refused = (what, { status }) => new Error(`Twitch refused ${what} (HTTP ${status}).`);

// --- Twitch ---

function createTwitch({ clientId, fetch }) {
  let token = null;
  let user = null;
  let clock = Date.now(); // Twitch's own clock, from its last answer

  async function request(url, init) {
    let response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_MS) });
    } catch {
      throw new Error('Could not reach Twitch. Check your internet connection.');
    }
    clock = Date.parse(response.headers.get('date')) || Date.now();
    return { ok: response.ok, status: response.status, body: (await response.json().catch(() => null)) ?? {} };
  }
  const post = (path, params) => request(`${AUTH_URL}/${path}`, { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...params }) });
  const helix = (method, path, query, json) => request(`${HELIX_URL}/${path}?${new URLSearchParams(query)}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Client-Id': clientId, ...(json && { 'Content-Type': 'application/json' }) },
    body: json && JSON.stringify(json),
  });
  const channel = () => ({ broadcaster_id: user.id, moderator_id: user.id });

  return {
    get user() { return user; },
    get isSignedIn() { return token !== null; },
    get clock() { return clock; },

    async signIn(say, pause) {
      const scopes = SCOPES.join(' ');
      const { ok, body } = await post('device', { scopes });
      if (!ok || !body.device_code || !String(body.verification_uri).startsWith('https://')) throw new Error('Twitch did not start the sign-in. Try again in a minute.');
      say(`\nOpen this page in the browser where you are signed in as the streamer, check the code ${body.user_code}, and approve:\n\n  ${body.verification_uri}\n\nWaiting for you...`);
      while (token === null) {
        await pause((body.interval ?? 5) * 1000);
        const reply = await post('token', { scopes, device_code: body.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
        if (reply.ok) token = reply.body.access_token;
        else if (reply.status < 500 && reply.body.message !== 'authorization_pending') throw new Error('The sign-in was refused, or the code ran out. Start the test again.');
      }
      const check = await request(`${AUTH_URL}/validate`, { headers: { Authorization: `OAuth ${token}` } });
      if (!check.ok) throw refused('the sign-in', check);
      if (!SCOPES.every((scope) => check.body.scopes?.includes(scope))) throw new Error('Twitch did not give all three permissions. Start the test again.');
      user = { id: check.body.user_id, login: check.body.login };
    },
    async signOut() {
      const { ok } = await post('revoke', { token });
      token = null;
      if (!ok) throw new Error('not cancelled');
    },

    async subscribe(sessionId) {
      const transport = { method: 'websocket', session_id: sessionId };
      const wanted = [
        { type: CHAT_EVENT, version: '1', condition: { broadcaster_user_id: user.id, user_id: user.id } },
        { type: HOLD_EVENT, version: '2', condition: { broadcaster_user_id: user.id, moderator_user_id: user.id } },
      ];
      for (const subscription of wanted) {
        const reply = await helix('POST', 'eventsub/subscriptions', {}, { ...subscription, transport });
        if (!reply.ok) throw refused(`to send "${subscription.type}"`, reply);
      }
    },

    async listTerms() {
      let terms = [];
      let after;
      do {
        const reply = await helix('GET', 'moderation/blocked_terms', { ...channel(), first: PAGE_SIZE, ...(after && { after }) });
        if (!reply.ok || !Array.isArray(reply.body.data)) throw refused('to show your blocked terms', reply);
        terms = [...terms, ...reply.body.data];
        after = reply.body.data.length ? reply.body.pagination?.cursor : undefined;
      } while (after);
      return terms;
    },
    addTerm: (text) => helix('POST', 'moderation/blocked_terms', channel(), { text }),
    async removeTerm(id) {
      const reply = await helix('DELETE', 'moderation/blocked_terms', { ...channel(), id });
      if (!reply.ok) throw refused('to remove a blocked term', reply);
    },
    /** Clears a held message without publishing it. 400 and 404 mean it was already decided or ran out. */
    async deny(messageId) {
      const reply = await helix('POST', 'moderation/automod/message', {}, { user_id: user.id, msg_id: messageId, action: 'DENY' });
      if (!reply.ok && reply.status !== 400 && reply.status !== 404) throw refused('to clear a held message', reply);
    },
  };
}

/** One connection for both normal chat and held messages, so that a gap in one is a gap in both. */
function listen(twitch, Socket, reconnectMs, onEvent) {
  let current = null;
  let closed = false;
  const link = { isUp: false, drops: 0, error: null, close() { closed = true; current?.close(); } };

  function open(url, isMove) {
    const socket = new Socket(url);
    let quiet;
    let quietMs = REQUEST_MS + KEEPALIVE_GRACE_MS;
    if (!isMove) current = socket;
    const lost = () => {
      clearTimeout(quiet);
      if (closed || socket !== current) return;
      current = null;
      link.isUp = false;
      link.drops++;
      socket.close();
      setTimeout(() => { if (!closed) open(EVENTSUB_URL, false); }, reconnectMs);
    };
    const welcome = ({ session }) => {
      const old = current;
      current = socket;
      if (old !== socket) old?.close();
      quietMs = (session.keepalive_timeout_seconds ?? 10) * 1000 + KEEPALIVE_GRACE_MS;
      if (isMove) return; // Twitch moved us; the subscriptions came along
      twitch.subscribe(session.id).then(() => { link.isUp = socket === current; }, (error) => { link.error = error; });
    };
    const arm = () => { clearTimeout(quiet); quiet = setTimeout(lost, quietMs); quiet.unref(); };
    socket.onclose = lost;
    socket.onerror = () => {}; // a close follows
    socket.onmessage = ({ data }) => {
      if (closed) return;
      try {
        const { metadata, payload } = JSON.parse(data);
        if (metadata.message_type === 'session_welcome') welcome(payload);
        else if (metadata.message_type === 'session_reconnect') open(payload.session.reconnect_url, true);
        else if (metadata.message_type === 'revocation') link.error = new Error('Twitch took the permission back.');
        else if (metadata.message_type === 'notification') onEvent(metadata, payload.event);
      } catch (error) { link.error = error; }
      arm();
    };
    arm();
  }
  open(EVENTSUB_URL, false);
  return link;
}

// --- The note of what this test added ---

function openNote(file) {
  let value = null;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`The note from the last run could not be read: ${file}\nLook for ${VOTES.join(', ')} in your blocked terms, remove them if they are not yours, and delete that file.`);
  }
  return {
    get value() { return value; },
    save(change) {
      value = { ...value, ...change };
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
      renameSync(`${file}.tmp`, file); // one step, so a crash cannot leave half a note
    },
    remove() { value = null; rmSync(file, { force: true }); },
  };
}

/** Take back everything in the note. Answers the channel's terms as they are afterwards. */
async function cleanUp(twitch, note, say) {
  const { terms } = note.value;
  const listed = await twitch.listTerms();
  for (const { text, id, askedAt } of terms) {
    // Without an id the answer to our request was lost. Only a word made at that moment can be ours.
    const ours = listed.find((term) => (id ? term.id === id : isSame(term.text, text) && Math.abs(Date.parse(term.created_at) - askedAt) < SAME_MOMENT_MS));
    if (ours) await twitch.removeTerm(ours.id);
    else if (listed.some((term) => isSame(term.text, text))) say(`"${text}" is in your blocked terms, but not from this test, so I left it alone.`);
  }
  for (const id of note.value.held) await twitch.deny(id);
  const after = await twitch.listTerms();
  if (terms.some(({ id }) => id && after.some((term) => term.id === id))) throw new Error('Twitch still lists a word this test added.');
  note.remove();
  return after;
}

// --- The result ---

function whereItWent({ text, held, chat }) {
  if (held) {
    const after = Number.isFinite(held.tookMs) ? ` after ${seconds(held.tookMs)}` : '';
    return `${text}: held, ${chat ? 'but ALSO shown in chat' : 'not in chat'}. The app got it from ${held.name}${after}.${held.isOurs ? '' : ' It was not held because of the test.'}`;
  }
  return `${text}: ${chat ? 'shown in chat' : 'nowhere. Not in chat, and the app did not get it'}.`;
}

/** @param {any} facts what the steps found; a missing one was not tried */
function describe(facts, hideNames) {
  const { first, burst, sentence, roles = {}, spellings = [] } = facts;
  const votes = [...(first ?? []), ...(burst ?? [])];
  const held = votes.filter((vote) => vote.held);
  const NOT_TRIED = 'NOT TRIED';

  const missing = () => {
    const shown = votes.filter((vote) => vote.chat).length;
    if (!votes.length) return NOT_TRIED;
    if (shown) return `FAIL. No: ${shown} of ${votes.length} votes showed in chat.`;
    if (facts.isVisible) return 'FAIL. No: the app saw nothing in chat, but one was visible when looking.';
    return `PASS. Yes: none of ${votes.length} votes showed in chat${facts.isVisible === false ? ', and nobody could see one when looking' : '. Nobody looked at chat by eye'}.${facts.wasSlow ? ' The very first one did: a new word needs a moment to work.' : ''}`;
  };
  const received = () => {
    if (!votes.length) return NOT_TRIED;
    if (held.length < votes.length) return `FAIL. No: the app got ${held.length} of ${votes.length} as held messages.`;
    const times = held.map((vote) => vote.held.tookMs).filter(Number.isFinite);
    return `${held.every((vote) => vote.held.name) ? 'PASS. Yes, with' : 'FAIL. Yes, but without'} the sender's name.${times.length ? ` Twitch took ${seconds(Math.min(...times))} to ${seconds(Math.max(...times))} to send each one on.` : ''}`;
  };
  const role = (vote) => {
    if (!vote) return NOT_TRIED;
    if (vote.chat) return 'FAIL. No: the vote showed in chat.';
    return vote.held ? 'PASS. Yes, held too.' : 'FAIL. Not in chat, but the app did not get it.';
  };
  const plainWord = () => {
    if (!sentence || !first?.[0].held?.isOurs) return NOT_TRIED;
    if (!sentence.held) return sentence.chat ? 'PASS. No: only !rock is caught.' : `${NOT_TRIED}. The sentence never arrived anywhere.`;
    if (!sentence.held.isOurs) return `${NOT_TRIED}. Something else on the channel held the sentence.`;
    const good = spellings.find((spelling) => spelling.works);
    if (good) return `PASS. Yes with "!rock", but written as "${good.term}" only !rock is caught.`;
    return `FAIL. Yes, "rock" in a sentence is caught.${spellings.length ? ` Written as ${spellings.map(({ term }) => `"${term}"`).join(' or ')} it did not work either.` : ' Other spellings were not tried.'}`;
  };
  const changed = () => {
    if (!burst) return NOT_TRIED;
    const arrived = burst.filter((vote) => vote.held);
    if (arrived.length < burst.length) return `FAIL. No: ${arrived.length} of ${burst.length} in a row arrived.`;
    const inOrder = arrived.every((vote, i) => i === 0 || arrived[i - 1].held.order < vote.held.order);
    return inOrder ? `PASS. Yes: ${burst.length} in a row arrived, in the order they were typed.` : `FAIL. All ${burst.length} arrived, but not in the order they were typed.`;
  };
  const sender = () => {
    if (!facts.notice) return NOT_TRIED;
    const verdict = { true: 'PASS', false: 'FAIL' }[facts.isNoticeFine] ?? 'NOT JUDGED';
    return `${verdict}. "${hideNames(facts.notice)}"${facts.laterNotice ? ` After it was cleared: "${hideNames(facts.laterNotice)}"` : ''}`;
  };

  return [
    'Hidden votes on Twitch, test result',
    `1. Kept out of chat? ${missing()}`,
    `2. Did the app get it? ${received()}`,
    `3a. Streamer held too? ${role(roles.streamer)}`,
    `3b. Moderator held too? ${role(roles.moderator)}`,
    `3c. VIP held too? ${role(roles.vip)}`,
    `4. Is a plain "rock" caught? ${plainWord()}`,
    `5. Change a vote, several in a row? ${changed()}`,
    `6. What the sender sees: ${sender()}`,
    `Clean-up: ${facts.cleanUp}`,
  ].join('\n');
}

// --- The test ---

/**
 * @param {{say: (text: string) => void, ask: (question: string) => Promise<string>, signal: AbortSignal}} person the streamer; the signal means stop
 * @param {{clientId: string, noteFile: string, fetch?: typeof fetch, WebSocket?: typeof WebSocket, timing?: typeof TIMING}} config
 * @returns {Promise<{ok: boolean, result: string}>} ok: the test got to its end and the channel is clean
 */
export async function runTest({ say, ask, signal }, { clientId, noteFile, fetch = globalThis.fetch, WebSocket = globalThis.WebSocket, timing = TIMING }) {
  const twitch = createTwitch({ clientId, fetch });
  const note = openNote(noteFile);
  const facts = { roles: {}, spellings: [], cleanUp: 'nothing was added to the channel.' };
  const ids = new Set(); // blocked terms that count as the test's
  const openRoles = new Set(); // commands the streamer still has to type
  let seen = [];
  let others = 0; // messages caught by the test's words that the test did not ask for
  const requested = new Set(); // every text the test asked someone to type
  let viewer = null;
  let link = null;
  let before = null;
  let isMine = false; // true once we know the note is about this channel

  // Wait for something, for at most `ms`. Stopping, or a lost permission, ends the wait at once.
  async function until(check, ms) {
    for (const end = Date.now() + ms; ;) {
      signal.throwIfAborted();
      if (link?.error) throw link.error;
      if (check()) return true;
      if (Date.now() >= end) return false;
      await delay(LOOK_EVERY_MS);
    }
  }
  const pause = (ms) => until(() => false, ms);
  async function yesNo(question) {
    for (;;) {
      const answer = simple(await ask(`${question} (y or n, Enter to skip) `));
      if (!answer) return null;
      if ('yes'.startsWith(answer)) return true;
      if ('no'.startsWith(answer)) return false;
    }
  }

  function onEvent(metadata, event) {
    const isHeld = metadata.subscription_type === HOLD_EVENT;
    const userId = isHeld ? event.user_id : event.chatter_user_id;
    const isTest = (userId === twitch.user.id || userId === viewer?.id) && requested.has(simple(event.message.text));
    const isOurs = isHeld && event.reason === 'blocked_term' && Boolean(event.blocked_term?.terms_found?.some((term) => ids.has(term.term_id)));
    if (isHeld && isTest && note.value) note.save({ held: [...note.value.held, event.message_id] });
    else if (isOurs) others++;
    seen = [...seen, {
      isHeld, isOurs, userId,
      name: isHeld ? event.user_name : event.chatter_user_name,
      login: event.chatter_user_login,
      text: event.message.text,
      badges: event.badges?.map((badge) => badge.set_id) ?? [],
      order: seen.length,
      // Both times are Twitch's own, so a wrong clock on this computer does not matter.
      tookMs: Math.max(0, Date.parse(metadata.message_timestamp) - Date.parse(event.held_at)),
    }];
  }

  const accountOf = { viewer: () => viewer, streamer: () => twitch.user };

  /** Have the streamer type some messages and see where each one turns up. Null when skipped. */
  async function send(who, messages, title) {
    const isSecond = who !== 'streamer';
    const name = isSecond ? viewer?.name : twitch.user.login;
    messages.forEach((text) => requested.add(simple(text)));
    for (;;) {
      if (!await until(() => link.isUp, RECONNECT_WAIT_MS)) throw new Error('The connection to Twitch did not come back.');
      const start = seen.length;
      const { drops } = link;
      const find = (text, isHeld) => seen.slice(start).find((item) => item.isHeld === isHeld && isSame(item.text, text) && (!viewer || item.userId === accountOf[who]().id)) ?? null;
      const isComplete = () => link.drops !== drops || messages.every((text) => find(text, true) || find(text, false));
      say(`\n${title}\nType this in your channel's chat with your ${isSecond ? 'SECOND' : 'STREAMING'} account${name ? ` (${name})` : ''}${messages.length > 1 ? ', one after the other as separate messages' : ''}:\n\n${messages.map((text) => `      ${text}`).join('\n')}\n`);
      while (!await until(isComplete, timing.arriveMs)) {
        const waiting = messages.filter((text) => !find(text, true) && !find(text, false));
        const answer = simple(await ask(`Still waiting for: ${waiting.join(', ')}. Twitch can refuse the same message twice within 30 seconds.\nEnter = keep waiting, x = I sent it and it never arrived, s = skip this part: `));
        if (answer === 's') return null;
        if (answer === 'x') break;
      }
      if (link.drops === drops) await until(() => link.drops !== drops, timing.settleMs); // could still show up in chat as well
      if (link.drops === drops) {
        const results = messages.map((text) => ({ text, held: find(text, true), chat: find(text, false) }));
        say(results.map((item) => `  -> ${whereItWent(item)}`).join('\n'));
        return results;
      }
      say('The connection to Twitch dropped, so that try does not count. Once more, please.');
    }
  }

  async function findViewer() {
    for (;;) {
      const hello = `hello ${1000 + Math.floor(Math.random() * 9000)}`;
      const sent = await send('anyone', [hello], 'First, a normal message, to check that I can read your chat.');
      const message = sent?.[0].chat;
      if (!message) throw new Error('I need one normal message from a second account before I can test anything. If chat refuses it, check whether your chat is for followers or subscribers only.');
      if (message.userId === twitch.user.id) { say('That came from your streaming account. Use the second one.'); continue; }
      const role = message.badges.find((badge) => badge === 'vip' || MODERATOR_BADGES.includes(badge));
      if (role) { say(`That account is a ${role === 'vip' ? 'VIP' : 'moderator'} on your channel. Use one that is a plain viewer, or take the role away first.`); continue; }
      return { id: message.userId, name: message.name, login: message.login };
    }
  }

  function useExisting(text, id) {
    ids.add(id);
    say(`"${text}" is already in your blocked terms. I use it as it is and will not remove it. If it is set to Private, the app gets nothing for it.`);
    return false;
  }

  async function addTerm(text) {
    for (let tries = 1; ; tries++) {
      signal.throwIfAborted();
      const listed = await twitch.listTerms(); // read right before adding: a moderator may have added it meanwhile
      const existing = listed.find((term) => isSame(term.text, text));
      if (existing) return useExisting(text, existing.id);
      const { terms } = note.value;
      const asked = { text, askedAt: twitch.clock, id: null };
      note.save({ terms: [...terms, asked] }); // on disk before Twitch is asked
      const reply = await twitch.addTerm(text);
      const id = reply.body.data?.[0]?.id;
      if (reply.ok && id) {
        const isNew = !listed.some((term) => term.id === id); // Twitch answers an existing term if it finds them alike
        note.save({ terms: isNew ? [...terms, { ...asked, id }] : terms });
        if (!isNew) return useExisting(text, id);
        ids.add(id);
        return true;
      }
      if (reply.status < 500) note.save({ terms }); // a clear no: nothing was added
      if (tries === TRIES || ![400, 409].includes(reply.status)) throw refused(`to block "${text}"`, reply);
      await pause(timing.retryMs); // Twitch documents 400 and 409 for "busy, please retry"
    }
  }

  async function tryRole(role, badges, vote) {
    const command = `/${role} ${viewer.login}`;
    const undo = `/un${role} ${viewer.login}`;
    const label = role === 'mod' ? 'a moderator' : 'a VIP';
    const answer = await ask(`\nNow the same as ${label}. With your streaming account, type ${command} in chat.\nPress Enter when Twitch confirms it, or type s to skip: `);
    if (simple(answer) === 's') return null;
    openRoles.add(undo);
    const sent = await send('viewer', [`hello as ${label}`, vote], `As ${label}:`);
    await ask(`Now take the role away: type ${undo} with your streaming account, then press Enter: `);
    openRoles.delete(undo);
    if (!sent) return null;
    const hasRole = sent[0].chat?.badges.some((badge) => badges.includes(badge));
    if (!hasRole) say(`Twitch did not show that account as ${label}, so this part does not count.`);
    return hasRole ? sent[1] : null;
  }

  async function trySpellings(isRockOurs) {
    if (!isRockOurs) return say('"!rock" is your own term, so I do not try other spellings of it.');
    say('\nA plain "rock" is caught too. I will try other spellings of the term.');
    for (const term of OTHER_SPELLINGS) {
      const last = note.value.terms.find(({ text }) => text === '!rock' || OTHER_SPELLINGS.includes(text));
      if (last) {
        await twitch.removeTerm(last.id);
        note.save({ terms: note.value.terms.filter((entry) => entry !== last) });
      }
      if (!await addTerm(term)) return;
      await pause(timing.takeEffectMs);
      const sent = await send('viewer', ['!rock', `they really rock ${facts.spellings.length + 1}`], `With the term written as "${term}":`);
      if (!sent) return;
      const works = Boolean(sent[0].held && !sent[0].chat && !sent[1].held && sent[1].chat);
      facts.spellings = [...facts.spellings, { term, works }];
      if (works) return;
    }
  }

  async function steps() {
    await ask([
      'This tests whether Twitch can keep votes out of your chat. It takes about 10 minutes.',
      '',
      '- You need a second Twitch account that is a plain viewer on your channel, signed in on your phone or in a private window.',
      '- You do not have to be live, and it is better if you are not.',
      '- Close streamDaddy first if it is running.',
      `- It adds ${VOTES.join(', ')} to your channel's blocked terms and removes them at the end. Press Ctrl+C to stop at any time; it cleans up then too.`,
      ...(note.value ? ['', 'The last run did not finish cleaning up. I will do that first. If another copy of this test is still running, stop that one.'] : []),
      '',
      'Press Enter to start: ',
    ].join('\n'));
    signal.throwIfAborted();
    await twitch.signIn(say, pause);
    if (!await yesNo(`\nSigned in as ${twitch.user.login}. Is that your streaming channel?`)) throw new Error('Then sign in to Twitch as the streamer in that browser, and start the test again. Nothing was changed.');
    if (note.value && note.value.channel !== twitch.user.id) throw new Error('The last run was on another channel and left words there. Start again and sign in as that channel first.');
    isMine = true;
    if (note.value) { await cleanUp(twitch, note, say); say('The leftovers of the last run are gone.'); }

    before = await twitch.listTerms();
    link = listen(twitch, WebSocket, timing.reconnectMs, onEvent);
    viewer = await findViewer();
    note.save({ channel: twitch.user.id, terms: [], held: [] });
    const isRockOurs = await addTerm('!rock');
    await addTerm('!paper');
    await addTerm('!scissors');
    say('\nThe three words are on. Messages with them should now be held.');
    await pause(timing.takeEffectMs);

    facts.first = await send('viewer', ['!rock'], 'A vote:');
    if (facts.first?.[0].chat) {
      say('That one showed in chat. A new word may need a moment, so one more try.');
      await pause(timing.takeEffectMs);
      const second = await send('viewer', ['!rock'], 'The same vote again:');
      if (second) { facts.wasSlow = !second[0].chat; facts.first = second; }
    }
    if (facts.first) {
      facts.isVisible = await yesNo(`Look at your chat from the second account, or signed out in a private window: https://www.twitch.tv/popout/${twitch.user.login}/chat\nCan you see !rock there as a normal chat message? A notice that it is being held does not count.`);
      facts.notice = (await ask('What did Twitch show the second account after it sent !rock? Type it in your own words (Enter to skip): ')).trim();
      if (facts.notice) facts.isNoticeFine = await yesNo('Would that be all right for your viewers?');
    }
    facts.sentence = (await send('viewer', ['this band will rock tonight'], 'A normal sentence with the word in it:'))?.[0];
    facts.burst = await send('viewer', VOTES, 'A viewer who keeps changing their mind. Type these quickly:');
    facts.roles.streamer = (await send('streamer', ['!paper'], 'Your own vote:'))?.[0];
    facts.roles.vip = await tryRole('vip', ['vip'], '!scissors');
    facts.roles.moderator = await tryRole('mod', MODERATOR_BADGES, '!paper');
    if (facts.sentence?.held?.isOurs) await trySpellings(isRockOurs);

    for (const id of note.value.held) await twitch.deny(id);
    if (facts.notice) facts.laterNotice = (await ask('\nI cleared the held messages without publishing them. Did the second account see anything new? Type it (Enter for nothing): ')).trim();
  }

  async function finish() {
    const added = note.value?.terms.map(({ text }) => text) ?? [];
    for (let tries = 1; isMine && note.value; tries++) {
      try {
        const after = await cleanUp(twitch, note, say);
        const isSameList = before && after.length === before.length && after.every((term) => before.some(({ id }) => id === term.id));
        facts.cleanUp = `the test's words are gone${isSameList ? ' and the list of blocked terms is as it was.' : '. The list of blocked terms changed in another way meanwhile.'}`;
        const extra = before ? after.filter((term) => !before.some(({ id }) => id === term.id)) : [];
        if (extra.length) say(`New in your blocked terms, not added by me: ${extra.map((term) => `"${term.text}"`).join(', ')}. Remove them if you do not want them.`);
      } catch (error) {
        if (tries < TRIES) { await delay(timing.retryMs); continue; }
        facts.cleanUp = 'NOT DONE. Words are still blocked.';
        say(`\nThe clean-up did not work: ${error.message}\nMay still be in your blocked terms: ${added.join(', ') || 'none of them'}\nStart this test again and it removes them first. Or do it by hand: Creator Dashboard, Settings, Moderation, Blocked terms and phrases.`);
        break;
      }
    }
    link?.close();
    if (twitch.isSignedIn) {
      await twitch.signOut().catch(() => say('Twitch did not confirm that the sign-in of this test was cancelled. It is not saved anywhere and runs out by itself.'));
    }
    if (others) say(`\n${others} other message${others > 1 ? 's' : ''} had one of the test's words and ${others > 1 ? 'are' : 'is'} waiting in your AutoMod queue. You decide there.`);
    if (openRoles.size) say(`\nStill to do, with your streaming account: ${[...openRoles].join(', ')}`);
  }

  let failure = null;
  try { await steps(); } catch (error) { failure = error; }
  if (failure) say(`\n${failure.message}`);
  await finish();

  const names = [twitch.user?.login, viewer?.login, viewer?.name].filter(Boolean);
  const hideNames = (text) => names.reduce((clean, name) => clean.replace(new RegExp(name, 'gi'), '(name)'), text);
  const result = describe(facts, hideNames);
  if (isMine) say(`\nCopy from here:\n\n${result}\n`);
  return { ok: !failure && !note.value, result };
}

export async function main({ clientId = process.env.TWITCH_CLIENT_ID?.trim() || DEFAULT_TWITCH_CLIENT_ID, ...deps } = {}) {
  const stopping = new AbortController();
  const { signal } = stopping;
  const say = (text) => { process.stdout.write(`${text}\n`); };
  const stop = (why) => {
    if (signal.aborted) return say('\nStill cleaning up. One moment.');
    stopping.abort(new Error(why));
  };
  const onSignal = () => stop('Stopped. Cleaning up...');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  prompt.on('SIGINT', onSignal);
  prompt.on('close', () => { if (!signal.aborted) onSignal(); });
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, onSignal);
  process.stdout.on('error', () => {}); // the window is gone; the clean-up still has to finish

  const ask = async (question) => {
    signal.throwIfAborted();
    const idle = AbortSignal.timeout(IDLE_MS);
    try {
      return await prompt.question(question, { signal: AbortSignal.any([signal, idle]) });
    } catch (error) {
      if (idle.aborted) stop('Nobody answered for 10 minutes, so I stopped. Cleaning up...');
      throw signal.reason ?? error;
    }
  };
  try {
    const { ok } = await runTest({ say, ask, signal }, { clientId, noteFile: join(userSettingsDir(), NOTE_NAME), ...deps });
    process.exitCode = ok ? 0 : 1;
  } finally {
    prompt.removeAllListeners('close');
    prompt.close();
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(name, onSignal);
  }
}

if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
