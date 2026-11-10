'use client';

import { sendApplicationCustomerMessage } from '@/lib/api';
import { useState } from 'react';

/** Must match the DLT promotional template seeded as template id 1077094180021594343c x/dgfgofqwdvcgg. */
const CUSTOMER_MESSAGE =
  'Click on www.moneycash.in to apply for the loan or to access your existing loan application.Thanks & Regards,MoneyCash';

export function SendCustomerMessageButton({
  token,
  applicationUuid,
  mobileNumber,
}: {
  token: string | null;
  applicationUuid: string;
  mobileNumber: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mobile = mobileNumber.trim();

  const handleSend = async () => {
    if (!token || busy || !mobile) return;
    const confirmed = window.confirm(
      `Send this SMS to ${mobile}?\n\n${CUSTOMER_MESSAGE}`,
    );
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    try {
      const result = await sendApplicationCustomerMessage(token, applicationUuid);
      window.alert(
        result.delivered
          ? `Message sent to ${mobile}.`
          : `The message was accepted, but SMS delivery is turned off in this environment, so ${mobile} was not texted.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to send the message to the customer.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <button
        type="button"
        className="min-h-[38px] rounded-[8px] border border-[#1c347d] bg-white px-4 text-[0.82rem] font-bold text-[#1c347d] hover:bg-[#f4f7fc] disabled:cursor-not-allowed disabled:opacity-55"
        disabled={!token || busy || !mobile}
        title={mobile ? `SMS ${mobile}` : 'No customer mobile number'}
        onClick={() => void handleSend()}
      >
        {busy ? 'Sending…' : 'Send message to customer'}
      </button>
      {error ? (
        <p className="m-0 mt-2 max-w-[280px] text-[0.82rem] leading-[1.45] text-[#b91c1c]">{error}</p>
      ) : null}
    </div>
  );
}
