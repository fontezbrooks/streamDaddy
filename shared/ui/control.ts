// Control actions. Only the home page and the dashboards can send one: they carry the control token.
import { useState } from 'react';
import { post as send, type Answer } from './requests.js';

const token = document.querySelector<HTMLMetaElement>('meta[name="control-token"]')?.content ?? '';

/** Sends one action. It never throws and it always ends: what went wrong is in `error`, in words for the page. */
export const post = <T,>(action: string, body: object = {}): Promise<Answer<T>> => send<T>(action, body, { token });

export interface Action {
  error: string;
  setError: (error: string) => void;
  act: <T>(action: string, body?: object) => Promise<Answer<T>>;
}

/** `post` for one part of a page: the last error stays on the page until the next try. */
export function useAction(): Action {
  const [error, setError] = useState('');
  const act = async <T,>(action: string, body: object = {}): Promise<Answer<T>> => {
    setError('');
    const answer = await post<T>(action, body);
    if (answer.error) setError(answer.error);
    return answer;
  };
  return { error, setError, act };
}
