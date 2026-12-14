import { SendMessageCommand } from '@aws-sdk/client-sqs';
import type { AccessChange } from './notify.js';

type Sender = { send(command: any): Promise<any> };

/**
 * D-30: one app-wide queue the collaboration server long-polls. The SDK retries sends; a final failure is
 * logged and not returned to the user, whose change is already committed (the 5-minute re-check catches up).
 */
export function sqsNotifier(sqs: Sender, queueUrl: string) {
  return async (documentId: string, { deleted }: AccessChange) => {
    try {
      await sqs.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify({ documentId, deleted }) }));
    } catch (error) {
      console.error(`access-change event for ${documentId} could not be queued:`, error);
    }
  };
}
