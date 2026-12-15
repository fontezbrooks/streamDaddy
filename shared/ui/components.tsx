// The design library's components. Their look is in ui.css, and every colour, space and radius there is a token
// from tokens.css. Names and chat text come from strangers; React writes them as plain text.
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes } from 'react';
import './ui.css';

interface PageProps {
  /** The game this dashboard is for. Left out on the home page. */
  game?: string;
  isLive: boolean;
  /** False until the first message from the server. */
  isLoaded: boolean;
  children: ReactNode;
}

/** The frame of every page: the name, the way back, and whether the page is live. */
export function Page({ game, isLive, isLoaded, children }: PageProps) {
  return (
    <>
      <header className="ui-header">
        <h1>streamDaddy {game && <small>{game}</small>}</h1>
        {game && <a href="/">All games</a>}
        <p role="status" className={`ui-live${isLive || !isLoaded ? ' is-live' : ''}`}>
          {isLive ? 'Live' : isLoaded ? 'Connection lost. Reconnecting…' : 'Connecting…'}
        </p>
      </header>
      <main>{children}</main>
    </>
  );
}

/** One box of a page, under its own heading. */
export function Card({ title, children }: { title: ReactNode; children: ReactNode }) {
  return <section className="ui-card"><h2>{title}</h2>{children}</section>;
}

/** A part of a card, with a line above it when it is not the first. */
export function Part({ title, children }: { title: string; children: ReactNode }) {
  return <div className="ui-part"><h3>{title}</h3>{children}</div>;
}

export const Row = ({ children }: { children: ReactNode }) => <div className="ui-row">{children}</div>;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: the one thing to press next. danger: stops something. */
  kind?: 'plain' | 'primary' | 'danger';
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ kind = 'plain', type = 'button', className = '', ...rest }: ButtonProps) {
  return <button type={type} className={`ui-button is-${kind} ${className}`.trim()} {...rest} />;
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** Takes the width that is left in its row. */
  isWide?: boolean;
}

export function Field({ label, isWide = false, ...input }: FieldProps) {
  return <label className={`ui-field${isWide ? ' is-wide' : ''}`}>{label} <input {...input} /></label>;
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  /** Each choice: its value and its text. */
  options: readonly (readonly [value: string | number, text: string])[];
}

export function Select({ label, options, ...select }: SelectProps) {
  return (
    <label className="ui-field">{label}{' '}
      <select {...select}>{options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select>
    </label>
  );
}

export function Check({ label, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="ui-check"><input type="checkbox" {...input} /> {label}</label>;
}

/** Where things stand, in bold. Read out when it changes. */
export function StatusLine({ tone = 'plain', children }: { tone?: 'plain' | 'ok' | 'bad'; children: ReactNode }) {
  return <p role="status" className={`ui-status is-${tone}`}>{children}</p>;
}

/** A clock. Not read out: it changes every second. */
export const Timer = ({ children }: { children: ReactNode }) => (children ? <p className="ui-timer" aria-live="off">{children}</p> : null);

export const Hint = ({ children }: { children: ReactNode }) => <p className="ui-hint">{children}</p>;

export const Warning = ({ children }: { children: ReactNode }) => <p role="status" className="ui-warning">{children}</p>;

/** Always on the page, empty or not, so that a screen reader says what is put in it. */
export const ErrorLine = ({ children }: { children: ReactNode }) => <p role="alert" className="ui-error">{children}</p>;

const TAGS: Record<string, string> = { twitch: 'TW', youtube: 'YT', sim: 'SIM' };

export function PlayerChip({ name, platform, state = '' }: { name: string; platform: string; state?: '' | 'out' | 'winner' }) {
  return (
    <li className={`tile ${state}`}>
      <span className="name">{name}</span>
      <span className={`tag ${platform}`}>{TAGS[platform] ?? platform.slice(0, 3).toUpperCase()}</span>
    </li>
  );
}
