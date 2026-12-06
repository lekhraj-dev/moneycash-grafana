import { CrmShell } from '@/components/layout/crm-shell';
import { RepaymentReportsPanel } from '@/components/reports/repayment-reports-panel';

export default function RepaymentReportPage() {
  return (
    <CrmShell title="Repayment Report" showPageHead={false} fillViewport>
      <RepaymentReportsPanel />
    </CrmShell>
  );
}
