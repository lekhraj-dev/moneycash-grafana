import { VendorApiStatsPanel } from '@/components/developer/vendor-api-stats-panel';
import { CrmShell } from '@/components/layout/crm-shell';

export default function DeveloperVendorApiStatsPage() {
  return (
    <CrmShell
      title="Vendor API Dashboard"
      subtitle="Success vs failure and HTTP status counts by provider, service and date range."
    >
      <VendorApiStatsPanel />
    </CrmShell>
  );
}