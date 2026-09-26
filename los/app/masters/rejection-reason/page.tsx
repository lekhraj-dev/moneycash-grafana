import { RejectionReasonPanel } from '@/components/masters/rejection-reason-panel';
import { CrmShell } from '@/components/layout/crm-shell';

export default function RejectionReasonPage() {
  return (
    <CrmShell
      title="Rejection Reasons"
      subtitle="Manage the rejection reason codes used when LOS rejects a lead or application."
    >
      <RejectionReasonPanel />
    </CrmShell>
  );
}
