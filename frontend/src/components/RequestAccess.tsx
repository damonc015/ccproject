import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { errMsg } from '../util';
import { Button, buttonClass } from './ui/button';
import { ErrorText } from './ui/feedback';

const RECHECK_MS = 3000;

/**
 * D-46: shown when a document cannot be opened. Missing and forbidden documents look the same (the API answers
 * 404 for both), so the wording covers both and the request always "succeeds". After asking, the page re-checks
 * and calls `onGranted` once the owner approves.
 */
export function RequestAccess({ documentId, onGranted }: { documentId: string; onGranted: () => void }) {
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!sent) return;
    const timer = setInterval(() => {
      api.getDocument(documentId).then(onGranted, () => {});
    }, RECHECK_MS);
    return () => clearInterval(timer);
  }, [sent, documentId, onGranted]);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.requestAccess(documentId, message.trim());
      setSent(true);
      setError('');
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  }

  return (
    <div className="grid min-h-full place-items-center p-4">
      <div className="flex w-full max-w-[400px] flex-col gap-3.5 rounded-xl border bg-card p-7">
        <ErrorText>This document doesn't exist or you don't have access.</ErrorText>
        {sent ? (
          <p role="status" className="text-[13px] text-muted-foreground">
            Request sent. This page opens the document as soon as the owner approves.
          </p>
        ) : (
          <form className="flex flex-col gap-2.5" onSubmit={send}>
            <label className="flex flex-col gap-1 text-[13px]">
              Message to the owner (optional)
              <textarea
                className="min-h-[64px] rounded-md border bg-background px-2.5 py-2 text-[13px]"
                maxLength={300}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>
            {error && <p className="text-[12.5px] text-bad">{error}</p>}
            <Button disabled={busy}>Request access</Button>
          </form>
        )}
        <Link className={buttonClass('outline', 'lg', 'w-full')} to="/">
          Back to documents
        </Link>
      </div>
    </div>
  );
}
