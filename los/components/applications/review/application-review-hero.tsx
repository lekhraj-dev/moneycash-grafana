'use client';

import {
  formatApplicationDisplayId,
  formatCityState,
  formatReviewInr,
  isApplicationIdentityVerified,
  personInitials,
} from '@/lib/application-review-format';
import {
  applicationRejectionHeadline,
  buildApplicationWorkspaceAlertText,
  formatApplicationStatusNote,
  isApplicationDisbursalFailed,
  isApplicationRecordRejected,
} from '@/lib/application-workspace-status';
import { isLosAadhaarKycComplete, type JourneyStep } from '@/lib/customer-journey';
import type { LosApplicationDetails } from '@/lib/api';
import { LosStatusPill } from '@/components/shared/los-status-pill';

export function ApplicationReviewHero({
  row,
  displayName,
  cibilScore,
  cibilCreditAssessmentCategory,
  loanAmount,
  journeySteps,
}: {
  row: LosApplicationDetails;
  displayName: string;
  cibilScore: number | null;
  cibilCreditAssessmentCategory?: string | null;
  loanAmount: string | number | null | undefined;
  journeySteps: JourneyStep[];
}) {
  const profile = row.lead.profile;
  const customerEmail = row.email?.trim() || profile?.emailId?.trim() || '';
  const isRejected = isApplicationRecordRejected(row);
  const disbursalFailed = isApplicationDisbursalFailed(row);
  const activeStep = journeySteps.find((step) => step.state === 'active');
  const stageLabel = isRejected
    ? applicationRejectionHeadline(row)
    : disbursalFailed
      ? row.statusLabel || 'Disbursal failed'
      : (activeStep?.label ?? row.statusLabel);
  const alertText = buildApplicationWorkspaceAlertText(row);
  const disbursalFailureNote = formatApplicationStatusNote(row.statusNote);
  const identityVerified = isApplicationIdentityVerified({
    kycStatus: row.kycStatus,
    panVerified: row.lead.panVerified ?? 0,
    hasAadhaar: isLosAadhaarKycComplete(row),
  });

  return (
    <section className={`ar-hero${isRejected ? ' is-rejected' : ''}${disbursalFailed ? ' is-disbursal-failed' : ''}`}>
      <div className="ar-hero-top">
        <div className="ah-av">{personInitials(profile?.fullName)}</div>
        <div className="ah-main">
          <div className="ah-name-row">
            <div className="ah-name">{displayName}</div>
            {isRejected ? (
              <LosStatusPill code={row.lead.statusCode.toUpperCase().includes('REJECT') ? row.lead.statusCode : row.statusCode} label={applicationRejectionHeadline(row)} />
            ) : disbursalFailed ? (
              <LosStatusPill code={row.statusCode} label={row.statusLabel || 'Disbursal failed'} />
            ) : null}
          </div>
          <div className="ah-meta">
            <span className="mono">{formatApplicationDisplayId(row.applicationNumber)}</span>
            {row.priorApplication?.uuid && row.priorApplication.applicationNumber ? (
              <>
                <span className="ah-sep">•</span>
                <a
                  className="ah-prior-app mono"
                  href={`/applications/${row.priorApplication.uuid}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open previous application ${row.priorApplication.applicationNumber}`}
                >
                  Prev {formatApplicationDisplayId(row.priorApplication.applicationNumber)}
                </a>
              </>
            ) : null}
            <span className="ah-sep">•</span>
            <span>{profile?.occupation ?? '—'}</span>
            <span className="ah-sep">•</span>
            <span>{formatCityState(profile?.city, profile?.state)}</span>
            <span className="ah-sep">•</span>
            <span className="mono">{row.mobileNumber}</span>
            <span className="ah-sep">•</span>
            <span>NBFC {row.nbfcName ?? '—'}</span>
            <span className="ah-sep">•</span>
            {customerEmail ? (
              <a className="ah-email" href={`mailto:${customerEmail}`} title={customerEmail}>
                {customerEmail}
              </a>
            ) : (
              <span>—</span>
            )}
            {identityVerified ? (
              <span className="ah-id-badge">
                <span className="ah-id-dot" aria-hidden />
                Identity verified
              </span>
            ) : null}
          </div>
        </div>
        <div className="ah-metrics">
          <div className="ah-metric">
            <div className="ah-mk">Loan offer</div>
            <div className="ah-mv">{formatReviewInr(loanAmount)}</div>
          </div>
          <div className="ah-metric">
            <div className="ah-mk">CIBIL score</div>
            <div className={`ah-mv${cibilScore != null ? ' cibil' : ''}`}>{cibilScore ?? '—'}</div>
          </div>
          <div className="ah-metric">
            <div className="ah-mk">Grade</div>
            <div className={`ah-mv${cibilCreditAssessmentCategory ? ' cibil' : ''}`}>
              {cibilCreditAssessmentCategory ?? '—'}
            </div>
          </div>
          <div className="ah-metric">
            <div className="ah-mk">{isRejected || disbursalFailed ? 'Status' : 'Stage'}</div>
            <div className="ah-mv">
              <span
                className={`ah-stage-pill${isRejected ? ' rejected' : ''}${disbursalFailed ? ' failed' : ''}`}
              >
                {stageLabel}
              </span>
            </div>
          </div>
        </div>
      </div>
      {isRejected && alertText ? (
        <div className="ar-rejection-banner" role="status">
          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v4M12 16h.01" strokeLinecap="round" />
          </svg>
          <div>
            <strong>This application cannot proceed.</strong>
            <span>{alertText}</span>
          </div>
        </div>
      ) : null}
      {disbursalFailed ? (
        <div className="ar-rejection-banner" role="status">
          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v4M12 16h.01" strokeLinecap="round" />
          </svg>
          <div>
            <strong>Disbursal failed — funds were not paid out.</strong>
            <span>{disbursalFailureNote || alertText || 'Payout did not complete.'}</span>
          </div>
        </div>
      ) : null}
    </section>
  );
}
