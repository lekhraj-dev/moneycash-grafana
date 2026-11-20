import { CrmShell } from '@/components/layout/crm-shell';
import { CibilPullSummaryPanel } from '@/components/reports/cibil-pull-summary-panel';

export default function CibilPullSummaryPage() {
  return (
    <CrmShell title="CIBIL Pull Summary" showPageHead={false} fillViewport>
      <CibilPullSummaryPanel />
    </CrmShell>
  );
}
