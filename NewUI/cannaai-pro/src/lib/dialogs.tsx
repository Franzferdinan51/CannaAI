import React, { useEffect, useRef, useState } from 'react';

/**
 * In-app replacements for the native window.confirm / window.prompt
 * dialogs (wave 34). Callers await a promise; <DialogHost /> (mounted
 * once in App) renders the request using the app's own modal styling.
 * If no host is mounted the promises resolve safely (false / null),
 * so a destructive action is never taken without a visible dialog.
 */

type ConfirmRequest = {
  kind: 'confirm';
  message: string;
  confirmLabel: string;
  resolve: (value: boolean) => void;
};

type PromptRequest = {
  kind: 'prompt';
  message: string;
  defaultValue: string;
  resolve: (value: string | null) => void;
};

type DialogRequest = ConfirmRequest | PromptRequest;

let enqueueRequest: ((request: DialogRequest) => void) | null = null;

export function confirmDialog(message: string, confirmLabel = 'Confirm'): Promise<boolean> {
  return new Promise((resolve) => {
    if (!enqueueRequest) {
      resolve(false);
      return;
    }
    enqueueRequest({ kind: 'confirm', message, confirmLabel, resolve });
  });
}

export function promptDialog(message: string, defaultValue = ''): Promise<string | null> {
  return new Promise((resolve) => {
    if (!enqueueRequest) {
      resolve(null);
      return;
    }
    enqueueRequest({ kind: 'prompt', message, defaultValue, resolve });
  });
}

export function DialogHost() {
  const [queue, setQueue] = useState<DialogRequest[]>([]);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const current = queue[0];

  useEffect(() => {
    enqueueRequest = (request) => setQueue((pending) => [...pending, request]);
    return () => {
      enqueueRequest = null;
    };
  }, []);

  useEffect(() => {
    if (current?.kind === 'prompt') {
      setValue(current.defaultValue);
      // Focus + select the prefilled value once the input is rendered.
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [current]);

  useEffect(() => {
    if (!current) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelCurrent();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  if (!current) return null;

  const finish = (request: DialogRequest, result: boolean | string | null) => {
    if (request.kind === 'confirm') {
      request.resolve(result === true);
    } else {
      request.resolve(typeof result === 'string' ? result : null);
    }
    setQueue((pending) => pending.slice(1));
  };

  const cancelCurrent = () => finish(current, current.kind === 'confirm' ? false : null);
  const acceptCurrent = () => finish(current, current.kind === 'confirm' ? true : value);

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-[100] p-4"
      onClick={cancelCurrent}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={current.message}
        className="bg-[#181b21] border border-gray-800 rounded-xl p-6 w-full max-w-md"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-white text-base mb-4">{current.message}</p>
        {current.kind === 'prompt' && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              acceptCurrent();
            }}
          >
            <input
              ref={inputRef}
              type="text"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              className="w-full px-4 py-2 mb-4 bg-[#252A33] border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500"
            />
          </form>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={cancelCurrent}
            className="px-4 py-2 rounded-lg border border-gray-700 text-gray-300 hover:text-white hover:bg-gray-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={acceptCurrent}
            className={
              current.kind === 'confirm' && current.confirmLabel === 'Delete'
                ? 'px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-500 transition-colors'
                : 'px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 transition-colors'
            }
          >
            {current.kind === 'confirm' ? current.confirmLabel : 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
}
