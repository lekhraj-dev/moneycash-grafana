import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';
import type { SentMessageInfo, Transporter } from 'nodemailer';
import { VENDOR_HTTP_METHOD } from '../constants/vendor-http-method.constants';
import { VendorApiService } from '../vendor/vendor-api.service';
import {
  buildEmailAuditRequestPayload,
  buildEmailSmtpAuditPath,
  resolveEmailProviderName,
} from './email-vendor-audit.util';
import {
  isEmailConfigured,
  resolveEmailFromConfig,
  resolveEmailTransportConfig,
  resolveLoanDocumentsEmailFromConfig,
  shouldUseZeptomailEmailApi,
} from './email-env.util';
import type { EmailAttachment, SendEmailAuditContext, SendEmailOptions } from './email.types';
import { ZeptomailEmailVendorService } from './zeptomail-email-vendor.service';

export type { EmailAttachment, SendEmailAuditContext, SendEmailOptions };

/**
 * Outbound email via Zeptomail REST API (preferred when `EMAIL_PROVIDER=zeptomail`)
 * or legacy SMTP nodemailer. Audited to `vendor_api_log` on every send.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly transporter: Transporter | null;
  private readonly transportConfig: ReturnType<typeof resolveEmailTransportConfig>;
  private readonly useZeptomailApi: boolean;

  constructor(
    private readonly config: ConfigService,
    private readonly vendorApi: VendorApiService,
    private readonly zeptomailEmail: ZeptomailEmailVendorService,
  ) {
    this.transportConfig = resolveEmailTransportConfig(config);
    this.useZeptomailApi = shouldUseZeptomailEmailApi(config);

    if (this.useZeptomailApi || !this.transportConfig) {
      this.transporter = null;
      if (this.useZeptomailApi) {
        this.logger.log(`Email transport: Zeptomail REST API (${this.zeptomailEmail.isConfigured() ? 'configured' : 'missing token/from'})`);
      }
      return;
    }

    const { host, port, secure, user, pass } = this.transportConfig;

    const connectionTimeoutMs = parsePositiveInt(this.config.get<string>('SMTP_CONNECTION_TIMEOUT_MS'), 25_000);
    const socketTimeoutMs = parsePositiveInt(this.config.get<string>('SMTP_SOCKET_TIMEOUT_MS'), 60_000);
    const family = parseSocketFamily(this.config.get<string>('SMTP_FAMILY'));

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      connectionTimeout: connectionTimeoutMs,
      socketTimeout: socketTimeoutMs,
      ...(family !== undefined ? { family } : {}),
      ...(user ? { auth: { user, pass } } : {}),
    });

    const providerLabel = this.transportConfig.provider ?? 'smtp';
    this.logger.log(
      `Email transport (${providerLabel} SMTP): ${host}:${port} secure=${secure} connectionTimeoutMs=${connectionTimeoutMs}` +
        `${family !== undefined ? ` family=${family}` : ''}`,
    );
  }

  isConfigured(): boolean {
    if (this.useZeptomailApi) {
      return this.zeptomailEmail.isConfigured();
    }
    return this.transporter !== null;
  }

  /** For error logs only (no credentials). */
  smtpEndpointLabel(): string | null {
    if (this.useZeptomailApi) {
      return isEmailConfigured(this.config) ? 'zeptomail-api' : null;
    }
    if (!this.transportConfig) return null;
    return `${this.transportConfig.host}:${this.transportConfig.port}`;
  }

  private formatFrom(override?: { address: string; name?: string }): string {
    if (override?.address?.trim()) {
      const name = override.name?.trim() || 'MoneyCash';
      return `"${name}" <${override.address.trim()}>`;
    }
    const cfg = this.useZeptomailApi ? resolveEmailFromConfig(this.config) : this.transportConfig;
    if (!cfg?.fromAddress) {
      throw new Error('Set EMAIL_FROM, MAIL_FROM_ADDRESS, or SMTP_USER for outbound email.');
    }
    return `"${cfg.fromName}" <${cfg.fromAddress}>`;
  }

  private loanDocumentsFrom(): { address: string; name?: string } | undefined {
    const cfg = resolveLoanDocumentsEmailFromConfig(this.config);
    if (!cfg?.fromAddress) return undefined;
    return { address: cfg.fromAddress, name: cfg.fromName };
  }

  /**
   * Sends an email. Throws if email is not configured or delivery fails.
   */
  async sendEmail(options: SendEmailOptions): Promise<void> {
    if (this.useZeptomailApi) {
      await this.zeptomailEmail.send({
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html ?? options.text,
        attachments: options.attachments,
        from: options.from,
        audit: options.audit,
      });
      return;
    }

    await this.sendViaSmtp(options);
  }

  private async sendViaSmtp(options: SendEmailOptions): Promise<void> {
    if (!this.transporter || !this.transportConfig) {
      throw new Error('Email transport is not configured (set EMAIL_HOST or SMTP_HOST).');
    }

    const from = this.formatFrom(options.from);
    const requestedAt = new Date();
    const auditPath = buildEmailSmtpAuditPath(this.transportConfig.host, this.transportConfig.port);
    const providerName = resolveEmailProviderName(this.config);
    const serviceName = options.audit?.serviceName ?? 'email-send';
    const leadId = options.audit?.leadId ?? null;
    const attachmentNames = options.attachments?.map((a) => a.filename) ?? [];
    const requestPayload = buildEmailAuditRequestPayload({
      from,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      attachmentCount: options.attachments?.length ?? 0,
      attachmentNames,
    });

    try {
      const info = (await this.transporter.sendMail({
        from,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html ?? options.text,
        ...(options.attachments?.length
          ? {
              attachments: options.attachments.map((attachment) => ({
                filename: attachment.filename,
                content: attachment.content,
                contentType: attachment.contentType ?? 'application/pdf',
              })),
            }
          : {}),
      })) as SentMessageInfo;

      this.vendorApi.auditOutboundCall({
        providerName,
        serviceName,
        requestMethod: VENDOR_HTTP_METHOD.POST,
        requestPath: auditPath,
        leadId,
        requestHeaders: {
          'content-type': 'message/rfc822',
          ...(this.transportConfig.user ? { 'smtp-auth-user': this.transportConfig.user } : {}),
        },
        requestPayload,
        responsePayload: serializeNodemailerResponse(info),
        httpStatus: 200,
        requestedAt,
        respondedAt: new Date(),
      });
    } catch (error) {
      const respondedAt = new Date();
      this.vendorApi.auditOutboundCall({
        providerName,
        serviceName,
        requestMethod: VENDOR_HTTP_METHOD.POST,
        requestPath: auditPath,
        leadId,
        requestHeaders: {
          'content-type': 'message/rfc822',
          ...(this.transportConfig.user ? { 'smtp-auth-user': this.transportConfig.user } : {}),
        },
        requestPayload,
        responsePayload: {
          error: error instanceof Error ? error.message : String(error),
        },
        httpStatus: null,
        requestedAt,
        respondedAt,
      });
      throw error;
    }
  }

  async sendOtpEmail(
    to: string,
    code: string,
    expiresAt: Date,
    audit?: Pick<SendEmailAuditContext, 'leadId'>,
  ): Promise<void> {
    const subject = 'Your MoneyCash verification code';
    const text = [
      `Your verification code is ${code}.`,
      `It expires at ${expiresAt.toISOString()} (UTC).`,
      '',
      'If you did not request this code, you can ignore this email.',
    ].join('\n');

    const html = `
      <p>Your verification code is <strong style="font-size:1.25em;letter-spacing:0.08em;">${escapeHtml(code)}</strong>.</p>
      <p style="color:#555;font-size:0.9em;">This code expires at ${escapeHtml(expiresAt.toISOString())} (UTC).</p>
      <p style="color:#555;font-size:0.85em;">If you did not request this code, you can ignore this email.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      audit: { serviceName: 'email-otp', leadId: audit?.leadId ?? null },
    });
  }

  async sendLoanDocumentsEmail(
    to: string,
    attachments: EmailAttachment[],
    audit?: Pick<SendEmailAuditContext, 'leadId'>,
  ): Promise<void> {
    const subject = 'Your MoneyCash loan documents';
    const text = [
      'Thank you for accepting your loan documents.',
      '',
      'Attached are your Sanction letter cum Key Fact Statement and Loan Agreement for your records.',
      '',
      'You can continue your application in the MoneyCash portal to complete KYC and bank verification.',
      '',
      'If you did not accept these documents, please contact support.',
    ].join('\n');

    const html = `
      <p>Thank you for accepting your loan documents.</p>
      <p>Attached are your <strong>Sanction letter cum Key Fact Statement</strong> and <strong>Loan Agreement</strong> for your records.</p>
      <p style="color:#555;font-size:0.9em;">You can continue your application in the MoneyCash portal to complete KYC and bank verification.</p>
      <p style="color:#555;font-size:0.85em;">If you did not accept these documents, please contact support.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      attachments,
      from: this.loanDocumentsFrom(),
      audit: { serviceName: 'email-loan-documents', leadId: audit?.leadId ?? null },
    });
  }

  /** Unsigned Key Fact emailed after references are saved (before eSign OTP). */
  async sendKycLetterEmail(
    to: string,
    attachments: EmailAttachment[],
    audit?: Pick<SendEmailAuditContext, 'leadId'>,
  ): Promise<void> {
    const subject = 'Your MoneyCash Sanction letter — Key Fact Statement';
    const text = [
      'Thank you for completing your references.',
      '',
      'Attached is your Sanction letter (Key Fact Statement) for your records.',
      '',
      'Please verify the OTP sent to your registered mobile number to receive your signed sanctioned letter.',
      '',
      'If you did not submit this application, please contact support.',
    ].join('\n');

    const html = `
      <p>Thank you for completing your references.</p>
      <p>Attached is your <strong>Sanction letter (Key Fact Statement)</strong> for your records.</p>
      <p style="color:#555;font-size:0.9em;">Please verify the OTP sent to your registered mobile number to receive your signed sanctioned letter.</p>
      <p style="color:#555;font-size:0.85em;">If you did not submit this application, please contact support.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      attachments,
      from: this.loanDocumentsFrom(),
      audit: { serviceName: 'email-kyc-letter', leadId: audit?.leadId ?? null },
    });
  }

  /** Signed Key Fact emailed after post-references eSign OTP. */
  async sendSanctionedLetterEmail(
    to: string,
    attachments: EmailAttachment[],
    audit?: Pick<SendEmailAuditContext, 'leadId'>,
  ): Promise<void> {
    const subject = 'Your MoneyCash sanctioned letter';
    const text = [
      'Thank you for verifying your OTP.',
      '',
      'Attached is your signed Sanction letter cum Key Fact Statement for your records.',
      '',
      'Your application has been submitted for review.',
      '',
      'If you did not request this, please contact support.',
    ].join('\n');

    const html = `
      <p>Thank you for verifying your OTP.</p>
      <p>Attached is your signed <strong>Sanction letter cum Key Fact Statement</strong> for your records.</p>
      <p style="color:#555;font-size:0.9em;">Your application has been submitted for review.</p>
      <p style="color:#555;font-size:0.85em;">If you did not request this, please contact support.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      attachments,
      from: this.loanDocumentsFrom(),
      audit: { serviceName: 'email-sanctioned-letter', leadId: audit?.leadId ?? null },
    });
  }

  async sendFinalSanctionLetterEmail(
    to: string,
    attachments: EmailAttachment[],
    audit?: Pick<SendEmailAuditContext, 'leadId'>,
  ): Promise<void> {
    const subject = 'Your MoneyCash loan has been disbursed — final sanction letter';
    const text = [
      'Good news — your MoneyCash loan has been disbursed.',
      '',
      'Attached is your final Sanction letter cum Key Fact Statement, including the Loan cum Commercial Terms, for your records.',
      '',
      'If you have any questions, please contact support.',
    ].join('\n');

    const html = `
      <p>Good news — your MoneyCash loan has been <strong>disbursed</strong>.</p>
      <p>Attached is your final <strong>Sanction letter cum Key Fact Statement</strong>, including the <strong>Loan cum Commercial Terms</strong>, for your records.</p>
      <p style="color:#555;font-size:0.85em;">If you have any questions, please contact support.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      attachments,
      from: this.loanDocumentsFrom(),
      audit: { serviceName: 'email-final-sanction-letter', leadId: audit?.leadId ?? null },
    });
  }

  /** NOC / loan closure letter after full repayment. */
  async sendNocLetterEmail(
    to: string,
    attachments: EmailAttachment[],
    audit?: Pick<SendEmailAuditContext, 'leadId'> & { supportEmail?: string },
  ): Promise<void> {
    const supportEmail = audit?.supportEmail?.trim() || 'support@aasrafincorp.com';
    const subject = 'Your MoneyCash loan closure / NOC letter';
    const text = [
      'Your MoneyCash loan has been fully repaid and closed.',
      '',
      'Attached is your No Objection Certificate (loan closure letter) for your records.',
      '',
      `If you have any questions, please contact ${supportEmail}.`,
    ].join('\n');

    const html = `
      <p>Your MoneyCash loan has been <strong>fully repaid and closed</strong>.</p>
      <p>Attached is your <strong>No Objection Certificate (loan closure letter)</strong> for your records.</p>
      <p style="color:#555;font-size:0.85em;">If you have any questions, please contact ${supportEmail}.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      attachments,
      from: this.loanDocumentsFrom(),
      audit: { serviceName: 'email-noc-letter', leadId: audit?.leadId ?? null },
    });
  }

  async sendLosInvitationEmail(
    to: string,
    invitation: { fullName: string; inviteUrl: string; expiresAt: Date },
  ): Promise<void> {
    const subject = 'Set up your MoneyCash LOS account';
    const expires = invitation.expiresAt.toISOString();
    const text = [
      `Hi ${invitation.fullName},`,
      '',
      'You have been invited to MoneyCash LOS. Open the link below to set your password:',
      invitation.inviteUrl,
      '',
      `This link expires at ${expires} (UTC).`,
      '',
      'If you did not expect this invitation, you can ignore this email.',
    ].join('\n');

    const html = `
      <p>Hi ${escapeHtml(invitation.fullName)},</p>
      <p>You have been invited to MoneyCash LOS. Click the button below to set your password.</p>
      <p><a href="${escapeHtml(invitation.inviteUrl)}" style="display:inline-block;padding:10px 16px;background:#172c71;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Set your password</a></p>
      <p style="color:#555;font-size:0.9em;">Or copy this link: ${escapeHtml(invitation.inviteUrl)}</p>
      <p style="color:#555;font-size:0.9em;">This link expires at ${escapeHtml(expires)} (UTC).</p>
      <p style="color:#555;font-size:0.85em;">If you did not expect this invitation, you can ignore this email.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      audit: { serviceName: 'email-los-invitation' },
    });
  }

  async sendLosPasswordResetEmail(
    to: string,
    reset: { fullName: string; resetUrl: string; expiresInMinutes: number },
  ): Promise<void> {
    const subject = 'Reset your MoneyCash LOS password';
    const text = [
      `Hi ${reset.fullName},`,
      '',
      'We received a request to reset your MoneyCash LOS password. Open the link below to choose a new one:',
      reset.resetUrl,
      '',
      `This link expires in ${reset.expiresInMinutes} minutes and can be used once.`,
      'Resetting your password signs you out of LOS on every device.',
      '',
      'If you did not request this, you can ignore this email; your password will not change.',
    ].join('\n');

    const html = `
      <p>Hi ${escapeHtml(reset.fullName)},</p>
      <p>We received a request to reset your MoneyCash LOS password. Click the button below to choose a new one.</p>
      <p><a href="${escapeHtml(reset.resetUrl)}" style="display:inline-block;padding:10px 16px;background:#172c71;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Reset password</a></p>
      <p style="color:#555;font-size:0.9em;">Or copy this link: ${escapeHtml(reset.resetUrl)}</p>
      <p style="color:#555;font-size:0.9em;">This link expires in ${reset.expiresInMinutes} minutes and can be used once. Resetting your password signs you out of LOS on every device.</p>
      <p style="color:#555;font-size:0.85em;">If you did not request this, you can ignore this email; your password will not change.</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      audit: { serviceName: 'email-los-password-reset' },
    });
  }

  async sendContactUsNotificationEmail(
    to: string,
    submission: {
      name: string;
      email: string;
      phone: string;
      subject: string;
      message: string;
      uuid: string;
    },
  ): Promise<void> {
    const subject = `Contact Us: ${submission.subject}`;
    const phoneDisplay = submission.phone ? `+91 ${submission.phone}` : '—';
    const text = [
      'New Contact Us form submission',
      '',
      `Name: ${submission.name}`,
      `Email: ${submission.email}`,
      `Phone: ${phoneDisplay}`,
      `Subject: ${submission.subject}`,
      '',
      'Message:',
      submission.message,
      '',
      `Reference: ${submission.uuid}`,
    ].join('\n');

    const html = `
      <p><strong>New Contact Us form submission</strong></p>
      <table style="border-collapse:collapse;font-size:14px;line-height:1.5;">
        <tr><td style="padding:4px 12px 4px 0;color:#555;font-weight:600;">Name</td><td>${escapeHtml(submission.name)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#555;font-weight:600;">Email</td><td><a href="mailto:${escapeHtml(submission.email)}">${escapeHtml(submission.email)}</a></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#555;font-weight:600;">Phone</td><td>${escapeHtml(phoneDisplay)}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#555;font-weight:600;">Subject</td><td>${escapeHtml(submission.subject)}</td></tr>
      </table>
      <p style="margin:16px 0 6px;color:#555;font-weight:600;">Message</p>
      <div style="white-space:pre-wrap;border:1px solid #e5e7eb;border-radius:8px;padding:12px;background:#f8fafc;">${escapeHtml(submission.message)}</div>
      <p style="margin-top:16px;color:#888;font-size:12px;">Reference: ${escapeHtml(submission.uuid)}</p>
    `.trim();

    await this.sendEmail({
      to,
      subject,
      text,
      html,
      audit: { serviceName: 'email-contact-us' },
    });
  }
}

function serializeNodemailerResponse(info: SentMessageInfo): Record<string, unknown> {
  return {
    messageId: info.messageId ?? null,
    response: info.response ?? null,
    accepted: info.accepted ?? [],
    rejected: info.rejected ?? [],
    envelope: info.envelope ?? null,
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseSocketFamily(raw: string | undefined): number | undefined {
  const t = raw?.trim().toLowerCase();
  if (t === '4' || t === 'ipv4') return 4;
  if (t === '6' || t === 'ipv6') return 6;
  return undefined;
}
