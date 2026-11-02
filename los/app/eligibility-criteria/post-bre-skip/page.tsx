import { PostBreSkipMobilesPanel } from '@/components/eligibility/post-bre-skip-mobiles-panel';
import { CrmShell } from '@/components/layout/crm-shell';

export default function PostBreSkipPage() {
  return (
    <CrmShell
      title="Skip Post BRE"
      subtitle="Mobiles on this list skip post-BRE and continue as a pass. Bureau fetch and the offer calculation still run. Removals are soft-deleted and retain full audit history."
    >
      <PostBreSkipMobilesPanel />
    </CrmShell>
  );
}
