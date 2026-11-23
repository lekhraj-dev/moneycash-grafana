import { RejectedDisbursalPanel } from '@/components/applications/rejected-disbursal-panel';
import { CrmShell } from '@/components/layout/crm-shell';

export default function RejectedDisbursalPage() {
  return (
    <CrmShell
      title="Rejected Disbursal"
      subtitle="Mark rejected applications disbursed when the payout and UTR are already known."
    >
      <RejectedDisbursalPanel />
    </CrmShell>
  );
}
