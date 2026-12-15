// Control actions. Only the home page and the dashboards can send one: they carry the control token.
import { useState } from 'react';

export interface Answer<T> {
  data: T | null;
  error: string | null;
}

const token = document.querySelector<HTMLMetaElement>('meta[name="control-token"]')?.content ?? '';

/** Sends one action. It never throws: what went wrong is in `error`, in words for the page. */
export async function post<T>(action: string, body: object = {}): Promise<Answer<T>> {
  try {
    const response = await fetch(`/api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Control-Token': token },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as { success: boolean; data?: T | null; error: string | null };
    return result.success ? { data: result.data ?? null, error: null } : { data: null, error: result.error ?? 'The server refused.' };
  } catch {
    return { data: null, error: 'Could not reach the server. Is it still running?' };
  }
}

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
