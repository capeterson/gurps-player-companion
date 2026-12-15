/**
 * Themed, accessible replacement for `window.prompt` in the editor's Link
 * flow. Portaled to <body> so its form never nests inside a host form (Enter
 * applies the link, never submits the surrounding entry).
 */

import { type FormEvent, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogState } from '../../hooks/useDialogState.ts';
import { normalizeLinkAddress } from './markdownSourceEdit.ts';

export interface LinkDialogValue {
  url: string;
  text: string;
  /** The selection already sits in a link, so Remove link is offered. */
  hasLink: boolean;
}

interface LinkDialogProps {
  /** Null keeps the dialog closed; a new object opens it with fresh fields. */
  value: LinkDialogValue | null;
  onApply: (link: { href: string; text: string }) => void;
  onRemove: () => void;
  onCancel: () => void;
}

export function LinkDialog({ value, onApply, onRemove, onCancel }: LinkDialogProps) {
  const open = value !== null;
  const ref = useDialogState(open);
  const titleId = useId();
  const urlId = useId();
  const textId = useId();
  const errorId = useId();
  // Fields reset whenever a new session (a new `value` object) opens.
  const [session, setSession] = useState<LinkDialogValue | null>(null);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (value !== session) {
    setSession(value);
    if (value) {
      setUrl(value.url);
      setText(value.text);
      setError(null);
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = normalizeLinkAddress(url);
    if (result.error !== undefined) {
      setError(result.error);
      return;
    }
    onApply({ href: result.href, text: text.trim() === '' ? '' : text });
  };

  return createPortal(
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      {open && (
        <form
          noValidate
          onSubmit={submit}
          className="modal-box max-h-[calc(var(--dialog-viewport-height,100dvh)-2rem)] max-w-[min(28rem,calc(var(--dialog-viewport-width,100dvw)-2rem))] overflow-y-auto rounded-2xl border border-base-300/60 bg-base-100"
        >
          <h3 id={titleId} className="font-display text-xl font-semibold">
            {value.hasLink ? 'Edit link' : 'Add link'}
          </h3>
          <div className="mt-3 space-y-3">
            <div className="form-control">
              <label htmlFor={urlId} className="label-text mb-1 block">
                Link address
              </label>
              <input
                id={urlId}
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                // biome-ignore lint/a11y/noAutofocus: the dialog's one primary field
                autoFocus
                className={`input input-bordered w-full${error ? ' input-error' : ''}`}
                value={url}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setError(null);
                }}
                onFocus={(e) => e.currentTarget.select()}
              />
              {error && (
                <p id={errorId} role="alert" className="mt-1 text-sm text-error">
                  {error}
                </p>
              )}
            </div>
            <div className="form-control">
              <label htmlFor={textId} className="label-text mb-1 block">
                Text to display
              </label>
              <input
                id={textId}
                type="text"
                autoComplete="off"
                className="input input-bordered w-full"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
          </div>
          <div className="modal-action flex-wrap">
            {value.hasLink && (
              <button type="button" className="btn btn-ghost mr-auto" onClick={onRemove}>
                Remove link
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Apply
            </button>
          </div>
        </form>
      )}
      <div className="modal-backdrop">
        <button type="button" tabIndex={-1} aria-label="Close" onClick={onCancel} />
      </div>
    </dialog>,
    document.body,
  );
}
