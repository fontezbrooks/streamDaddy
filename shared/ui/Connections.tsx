// The chats, the same on the home page and on both dashboards: how each one is doing, the Twitch sign-in and the
// link of the YouTube stream. The connections belong to the server, so they stay when the game is changed.
import { useState, type FormEvent } from 'react';
import { Button, Card, ErrorLine, Field, Hint, Part, Row, StatusLine, Warning } from './components';
import { useAction } from './control';
import type { PublicState } from './live';
import { twitchLine, youtubeLine } from './words.js';

/** The sign-in code. It comes back from the Connect Twitch request, to this page only. */
interface Code {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
}

const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function CodeSteps({ code }: { code: Code }) {
  return (
    <ol className="ui-steps">
      <li>Open <a href={code.verificationUri} target="_blank" rel="noopener noreferrer">Twitch's sign-in page</a> and sign in as the streamer.</li>
      <li>Check that Twitch shows this code, then approve: <strong className="ui-code">{code.userCode}</strong></li>
      <li>Come back here. The code works until {timeOf(code.expiresAt)}.</li>
    </ol>
  );
}

function Twitch({ state }: { state: PublicState }) {
  const { twitch, chats } = state;
  const { act, error } = useAction();
  const [code, setCode] = useState<Code | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const status = twitch?.status ?? 'unconfigured';
  const isPending = status === 'pending';
  const shownCode = isPending ? code : null;
  const line = twitchLine(twitch, chats.find(({ platform }) => platform === 'twitch'));

  const connect = async () => {
    setIsAsking(true); // one request at a time
    const { data } = await act<Code>('twitch-connect');
    if (data?.verificationUri.startsWith('https://')) setCode(data);
    setIsAsking(false);
  };
  return (
    <Part title="Twitch">
      <StatusLine tone={line.tone}>{line.text}</StatusLine>
      {shownCode && <CodeSteps code={shownCode} />}
      {status !== 'manual' && (
        <Row>
          {status !== 'connected' && !shownCode && (
            <Button kind="primary" disabled={isAsking || status === 'unconfigured'} onClick={() => void connect()}>{isPending ? 'Show the code again' : 'Connect Twitch'}</Button>
          )}
          {(isPending || status === 'connected') && <Button onClick={() => void act('twitch-disconnect')}>{isPending ? 'Cancel' : 'Disconnect Twitch'}</Button>}
        </Row>
      )}
      {twitch?.message && <p role="status">{twitch.message}</p>}
      <ErrorLine>{error}</ErrorLine>
    </Part>
  );
}

const KEY_PAGE = 'https://console.cloud.google.com/apis/library/youtube.googleapis.com';

function HowToAddTheKey() {
  return (
    <p>
      In <a href={KEY_PAGE} target="_blank" rel="noopener noreferrer">Google Cloud</a>, make a project, switch on YouTube Data API v3 and create an API key; it is free.
      Then put the line <code>YOUTUBE_API_KEY=your-key</code> in the file <code>.env</code> in the streamDaddy folder (make the file if it is not there) and restart.
    </p>
  );
}

function YouTube({ state }: { state: PublicState }) {
  const { youtube, chats, youtubeNote, youtubeWarning } = state;
  const { act, error } = useAction();
  const chat = chats.find(({ platform }) => platform === 'youtube');
  const line = youtubeLine(youtube, chat);
  const { videoId } = youtube;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const { error: refused } = await act('youtube-link', { link: new FormData(form).get('link') });
    // A refused link stays in the field so it can be corrected.
    if (!refused) form.reset();
  };
  return (
    <Part title="YouTube">
      <StatusLine tone={line.tone}>{line.text}</StatusLine>
      {!youtube.hasKey && <HowToAddTheKey />}
      {youtube.hasKey && (
        <>
          {videoId && <p>Stream: <a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener noreferrer">youtube.com/watch?v={videoId}</a></p>}
          <form onSubmit={(event) => void submit(event)}>
            <Row>
              <Field isWide name="link" type="text" inputMode="url" autoComplete="off" spellCheck={false}
                label={videoId ? 'Link of another live stream. It replaces this one.' : 'Link of your live stream'} placeholder="https://www.youtube.com/watch?v=…" />
              <Button type="submit" kind={videoId && chat?.status !== 'error' ? 'plain' : 'primary'}>Use this stream</Button>
            </Row>
          </form>
          <ErrorLine>{error}</ErrorLine>
          {videoId && (
            <Row>
              {chat?.status === 'error' && <Button onClick={() => void act('youtube-link', { link: videoId })}>Try again</Button>}
              <Button onClick={() => void act('youtube-disconnect')}>Disconnect YouTube</Button>
            </Row>
          )}
        </>
      )}
      {youtubeNote && <Hint>{youtubeNote}</Hint>}
      {youtubeWarning && <Warning>{youtubeWarning}</Warning>}
    </Part>
  );
}

export function Connections({ state }: { state: PublicState }) {
  return (
    <Card title="Your chats">
      <Hint>Both games use these. They stay connected when you change the game.</Hint>
      <Twitch state={state} />
      <YouTube state={state} />
    </Card>
  );
}
