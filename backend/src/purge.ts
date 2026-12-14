// LF5 (D-33): triggered by the Documents table stream; purges a deleted document's versions, runs and threads.
interface StreamRecord { eventName?: string; dynamodb?: { Keys?: { documentId?: { S?: string } } } }

export function purgeHandler(store: { purgeDocument(documentId: string): Promise<void> }) {
  // A thrown error makes Lambda retry the batch, then send it to the on-failure queue (alarmed).
  return async (event: { Records?: StreamRecord[] }) => {
    for (const record of event.Records ?? []) {
      const documentId = record.dynamodb?.Keys?.documentId?.S;
      if (record.eventName === 'REMOVE' && documentId) await store.purgeDocument(documentId);
    }
  };
}
