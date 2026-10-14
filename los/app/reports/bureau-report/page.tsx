import { CrmShell } from '@/components/layout/crm-shell';
import { BureauReportsPanel } from '@/components/reports/bureau-reports-panel';

export default function BureauReportPage() {
  return (
    <CrmShell title="Bureau Report" showPageHead={false} fillViewport>
      <BureauReportsPanel />
    </CrmShell>
  );
}
