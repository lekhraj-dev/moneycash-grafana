import { CrmShell } from '@/components/layout/crm-shell';
import { CicReportsPanel } from '@/components/reports/cic-reports-panel';

export default function CicReportPage() {
  return (
    <CrmShell title="CIC Report" showPageHead={false} fillViewport>
      <CicReportsPanel />
    </CrmShell>
  );
}
