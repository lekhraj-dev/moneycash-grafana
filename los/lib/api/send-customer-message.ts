import { authorizedLosRequest } from './_shared';

export type SendCustomerMessageResult = {
  success: true;
  delivered: boolean;
  messageId: string | null;
};

export async function sendApplicationCustomerMessage(
  token: string,
  applicationUuid: string,
): Promise<SendCustomerMessageResult> {
  return authorizedLosRequest(
    token,
    `/applications/${encodeURIComponent(applicationUuid)}/send-customer-message`,
    { method: 'POST' },
    'Failed to send the message to the customer.',
  );
}
