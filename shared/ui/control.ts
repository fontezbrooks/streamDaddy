// Control actions. Only the home page and the dashboards can send one: they carry the control token.
import { useState } from 'react';
import { post as send, type Answer } from './requests.ts';
import type { Answers } from '../messages.ts';

const token = document.querySelector<HTMLMetaElement>('meta[name="control-token"]')?.content ?? '';

/** Sends one action. It never throws and it always ends: what went wrong is in `error`, in words for the page. */
export const post = <Name extends keyof Answers>(action: Name, body: object = {}): Promise<Answer<Answers[Name]>> => send(action, body, { token });

export interface Action {
  error: string;
  setError: (error: string) => void;
  act: typeof post;
}

/** `post` for one part of a page: the last error stays on the page until the next try. */
export function useAction(): Action {
  const [error, setError] = useState('');
  const act: typeof post = async (action, body) => {
    setError('');
    const answer = await post(action, body);
    if (answer.error) setError(answer.error);
    return answer;
  };
  return { error, setError, act };
}
