/**
 * Push invalidation: after the database commits an access change, tell the collaboration server
 * so open sessions pick up the new role at once. Delivery is retried; if it still fails, the
 * collab server's periodic re-check (anti-entropy) bounds how long a stale role can last.
 */
/** `deleted`: the document itself is gone, so the collaboration server also drops its stored state. */
export interface AccessChange { deleted: boolean }
/** Called after an access change commits; the route awaits it (a promise) before responding. */
export type AccessChanged = (documentId: string, change: AccessChange) => unknown;

export function createAccessNotifier(url: string, secret: string, { retryDelaysMs = [250, 1000] } = {}) {
  return async (documentId: string, { deleted }: AccessChange) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': secret },
          body: JSON.stringify({ documentId, deleted }),
          signal: AbortSignal.timeout(3000),
        });
        if (response.ok) return;
        throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        if (attempt >= retryDelaysMs.length) {
          console.error(`access-changed notification for ${documentId} failed after ${attempt + 1} attempts:`, error);
          return;
        }
        await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
      }
    }
  };
}
