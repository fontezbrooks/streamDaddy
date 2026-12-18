import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeLink } from '../youtube-link.ts';

const ID = 'dQw4-9Wg_cQ';

test('the video id is found in every kind of link a streamer is likely to copy', () => {
  for (const link of [
    `https://www.youtube.com/watch?v=${ID}`,
    `http://youtube.com/watch?v=${ID}`,
    `youtube.com/watch?v=${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `m.youtube.com/watch?v=${ID}`,
    `HTTPS://WWW.YouTube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?app=desktop&v=${ID}&t=42s&si=abc#chat`,
    `https://www.youtube.com/watch/?v=${ID}`,
    `https://youtu.be/${ID}`,
    `youtu.be/${ID}?si=AbCdEf&t=10`,
    `https://www.youtube.com/live/${ID}`,
    `https://youtube.com/live/${ID}?feature=share`,
    `m.youtube.com/live/${ID}/`,
    `https://studio.youtube.com/video/${ID}/livestreaming`,
    `studio.youtube.com/video/${ID}/livestreaming?c=UCxyz`,
    `https://studio.youtube.com/video/${ID}/edit`,
    `https://www.youtube.com/live_chat?is_popout=1&v=${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    ID,
    `  ${ID}\n`,
  ]) assert.deepEqual(parseYouTubeLink(link), { ok: true, videoId: ID }, link);
});

test('a link to a channel holds no id, and the answer says so', () => {
  for (const link of [
    'https://www.youtube.com/@some.streamer/live', 'youtube.com/@name', 'https://youtube.com/channel/UCabcdefghijk/live',
    'youtube.com/c/Name/live', 'youtube.com/user/name', 'https://studio.youtube.com/channel/UCabc/livestreaming',
  ]) {
    const answer = parseYouTubeLink(link);
    assert.equal(answer.ok, false, link);
    assert.match(answer.error, /channel.*does not say which stream.*Share/s, link);
  }
});

test('anything else is refused with a sentence that says what to paste', () => {
  for (const link of [
    '', '   ', 'hello', undefined, null, 42, { v: ID }, 'x'.repeat(5000),
    'https://www.twitch.tv/somebody', `https://evil.example/watch?v=${ID}`, `https://youtube.com.evil.example/watch?v=${ID}`,
    `https://youtube.com@evil.example/watch?v=${ID}`, `https://notyoutube.com/watch?v=${ID}`, `javascript:alert(1)//youtu.be/${ID}`,
    `ftp://youtube.com/watch?v=${ID}`, 'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short', `https://www.youtube.com/watch?v=${ID}x`,
    `https://youtu.be/${ID}x`, 'https://www.youtube.com/playlist?list=PL123', `https://www.youtube.com/watch?v=${ID.slice(0, 10)}%26`, 'youtube.com/live',
  ]) {
    const answer = parseYouTubeLink(link);
    assert.equal(answer.ok, false, String(link).slice(0, 80));
    assert.match(answer.error, /Paste the link.*youtube\.com\/watch\?v=/, String(link).slice(0, 80));
  }
});
