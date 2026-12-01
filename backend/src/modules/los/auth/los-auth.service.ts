import {
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import {
  LOS_PASSWORD_RESET_EXPIRED_MESSAGE,
  LOS_PASSWORD_RESET_MAX_PER_EMAIL,
  LOS_PASSWORD_RESET_MAX_PER_IP,
  LOS_PASSWORD_RESET_PREFIX,
  LOS_PASSWORD_RESET_RATE_EMAIL_PREFIX,
  LOS_PASSWORD_RESET_RATE_IP_PREFIX,
  LOS_PASSWORD_RESET_RATE_WINDOW_SECONDS,
  LOS_PASSWORD_RESET_REQUESTED_MESSAGE,
  LOS_PASSWORD_RESET_TTL_MINUTES,
  LOS_PASSWORD_RESET_TTL_SECONDS,
  LOS_PASSWORD_RESET_USER_PREFIX,
} from '../../../common/constants/los-auth.constants';
import { EmailService } from '../../../common/email/email.service';
import { RedisService } from '../../../common/redis/redis.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LosLoginDto } from './dto/login.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { generateLinkToken, hashLinkToken, maskEmail, resolveLosFrontendUrl } from './los-auth-link.util';
import { LosPermissionService } from './los-permission.service';
import { LosSessionService, type LosSessionPayload } from './los-session.service';
import { serializeLosUser } from './serialize-los-user';
import { TurnstileService } from './turnstile.service';

type PasswordResetRecord = { userId: string; expiresAt: string };

function isPasswordResetRecord(value: unknown): value is PasswordResetRecord {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.userId === 'string' && typeof v.expiresAt === 'string';
}

@Injectable()
export class LosAuthService {
  private readonly logger = new Logger(LosAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly losSession: LosSessionService,
    private readonly losPermissions: LosPermissionService,
    private readonly redis: RedisService,
    private readonly emailService: EmailService,
    private readonly config: ConfigService,
    private readonly turnstile: TurnstileService,
  ) {}

  async login(dto: LosLoginDto, remoteIp?: string) {
    await this.turnstile.assertValid(dto.captchaToken, remoteIp);

    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.client.user.findUnique({
      where: { email },
      include: { userRole: true },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (!user.password) {
      throw new UnauthorizedException('Complete your registration from the invitation email first.');
    }

    if (!user.isActive) {
      throw new UnauthorizedException('This account is inactive.');
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const loggedInUser = await this.prisma.client.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
      include: { userRole: true },
    });

    const serializedUser = serializeLosUser(loggedInUser);
    const token = await this.losSession.createSession({
      userId: serializedUser.id,
      email: serializedUser.email,
      roleId: serializedUser.roleId,
      roleName: serializedUser.roleName,
      hierarchyLevel: serializedUser.hierarchyLevel,
    });

    const { keys: permissions } = await this.losPermissions.getRolePermissions(serializedUser.roleId);

    return {
      user: { ...serializedUser, permissions },
      token,
    };
  }

  /** Signed-in user plus the live permissions of their role — polled by the LOS UI to pick up Admin changes. */
  async me(session: LosSessionPayload) {
    const { keys: permissions } = await this.losPermissions.getRolePermissions(session.roleId);
    return {
      user: {
        id: session.userId,
        email: session.email,
        roleId: session.roleId,
        role: session.roleName,
        roleName: session.roleName,
        hierarchyLevel: session.hierarchyLevel ?? null,
        permissions,
      },
    };
  }

  async getInvitation(token: string) {
    const user = await this.findValidInvitation(token);

    return {
      fullName: user.fullName,
      email: user.email,
      roleName: user.userRole?.name ?? null,
      expiresAt: user.invitationExpiresAt!.toISOString(),
    };
  }

  async acceptInvitation(token: string, dto: AcceptInvitationDto) {
    const user = await this.findValidInvitation(token);
    const password = await bcrypt.hash(dto.password, 10);

    await this.prisma.client.user.update({
      where: { id: user.id },
      data: {
        password,
        isActive: true,
        invitationTokenHash: null,
        invitationSentAt: null,
        invitationExpiresAt: null,
        registrationCompletedAt: new Date(),
      },
    });

    return {
      message: 'Password set successfully. You can now sign in.',
    };
  }

  async updatePassword(userId: string, dto: UpdatePasswordDto) {
    const id = BigInt(userId);
    const user = await this.prisma.client.user.findUnique({
      where: { id },
      select: { id: true, password: true, isActive: true },
    });

    if (!user || !user.isActive || !user.password) {
      throw new UnauthorizedException('Invalid user session');
    }

    const isPasswordValid = await bcrypt.compare(dto.currentPassword, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const newPasswordHash = await bcrypt.hash(dto.newPassword, 10);
    await this.prisma.client.user.update({
      where: { id: user.id },
      data: { password: newPasswordHash },
    });

    return { success: true };
  }

  /**
   * Starts a forgot-password flow. Always answers with the same message so the
   * endpoint cannot be used to discover which emails have LOS accounts.
   */
  async requestPasswordReset(dto: ForgotPasswordDto, clientIp: string | undefined) {
    const frontendUrl = resolveLosFrontendUrl(this.config);
    if (!this.emailService.isConfigured() || !frontendUrl) {
      throw new ServiceUnavailableException('Password reset is not available right now. Contact your admin.');
    }

    const email = dto.email.trim().toLowerCase();
    await this.enforceResetRateLimit(`${LOS_PASSWORD_RESET_RATE_EMAIL_PREFIX}${email}`, LOS_PASSWORD_RESET_MAX_PER_EMAIL);
    if (clientIp) {
      await this.enforceResetRateLimit(`${LOS_PASSWORD_RESET_RATE_IP_PREFIX}${clientIp}`, LOS_PASSWORD_RESET_MAX_PER_IP);
    }

    const user = await this.prisma.client.user.findUnique({
      where: { email },
      select: { id: true, fullName: true, email: true, isActive: true, password: true },
    });

    // Inactive users and invitees who never set a password get no link (invitees use Resend invitation).
    if (!user || !user.isActive || !user.password) {
      this.logger.log(`LOS password reset requested for ineligible email ${maskEmail(email)}; no email sent.`);
      return { message: LOS_PASSWORD_RESET_REQUESTED_MESSAGE };
    }

    const userId = user.id.toString();
    const { rawToken, tokenHash } = generateLinkToken();
    const expiresAt = new Date(Date.now() + LOS_PASSWORD_RESET_TTL_SECONDS * 1000);
    const userKey = `${LOS_PASSWORD_RESET_USER_PREFIX}${userId}`;

    // One live link per user: requesting again cancels the previous link.
    const previousHash = await this.redis.client.get(userKey);
    const tx = this.redis.client.multi();
    if (previousHash) tx.del(`${LOS_PASSWORD_RESET_PREFIX}${previousHash}`);
    tx.set(
      `${LOS_PASSWORD_RESET_PREFIX}${tokenHash}`,
      JSON.stringify({ userId, expiresAt: expiresAt.toISOString() } satisfies PasswordResetRecord),
      'EX',
      LOS_PASSWORD_RESET_TTL_SECONDS,
    );
    tx.set(userKey, tokenHash, 'EX', LOS_PASSWORD_RESET_TTL_SECONDS);
    await tx.exec();

    // Not awaited: the response time must not depend on whether the account exists.
    void this.emailService
      .sendLosPasswordResetEmail(user.email, {
        fullName: user.fullName,
        resetUrl: `${frontendUrl}/reset-password/${rawToken}`,
        expiresInMinutes: LOS_PASSWORD_RESET_TTL_MINUTES,
      })
      .then(() => this.logger.log(`LOS password reset link emailed to ${maskEmail(user.email)}.`))
      .catch((error: unknown) =>
        this.logger.error(
          `Failed to email LOS password reset link to ${maskEmail(user.email)}`,
          error instanceof Error ? error.stack : error,
        ),
      );

    return { message: LOS_PASSWORD_RESET_REQUESTED_MESSAGE };
  }

  /** Validates a reset link before the UI shows the new-password form. */
  async getPasswordReset(token: string) {
    const record = await this.readPasswordResetRecord(hashLinkToken(token));
    const user = record ? await this.findResettableUser(record.userId) : null;
    if (!record || !user) {
      throw new GoneException(LOS_PASSWORD_RESET_EXPIRED_MESSAGE);
    }
    return { email: maskEmail(user.email), expiresAt: record.expiresAt };
  }

  /** Sets the new password, burns the link and signs the user out of every existing session. */
  async resetPassword(token: string, dto: ResetPasswordDto) {
    const resetKey = `${LOS_PASSWORD_RESET_PREFIX}${hashLinkToken(token)}`;

    // GET + DEL in one transaction: a link can be redeemed only once, even under concurrent submits.
    const result = await this.redis.client.multi().get(resetKey).del(resetKey).exec();
    const raw = result?.[0]?.[1];
    const record = typeof raw === 'string' ? this.parsePasswordResetRecord(raw) : null;
    const user = record ? await this.findResettableUser(record.userId) : null;
    if (!record || !user) {
      throw new GoneException(LOS_PASSWORD_RESET_EXPIRED_MESSAGE);
    }

    const password = await bcrypt.hash(dto.password, 10);
    await this.prisma.client.user.update({
      where: { id: user.id },
      data: { password },
    });

    await this.redis.client.del(`${LOS_PASSWORD_RESET_USER_PREFIX}${record.userId}`);
    const revoked = await this.losSession.revokeAllSessionsForUser(record.userId);
    this.logger.log(`LOS password reset for ${maskEmail(user.email)}; revoked ${revoked} session(s).`);

    return { message: 'Your password has been reset. Sign in with your new password.' };
  }

  private async enforceResetRateLimit(key: string, max: number) {
    const count = await this.redis.client.incr(key);
    if (count === 1) {
      await this.redis.client.expire(key, LOS_PASSWORD_RESET_RATE_WINDOW_SECONDS);
    }
    if (count > max) {
      throw new HttpException(
        'Too many password reset requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async readPasswordResetRecord(tokenHash: string): Promise<PasswordResetRecord | null> {
    const raw = await this.redis.client.get(`${LOS_PASSWORD_RESET_PREFIX}${tokenHash}`);
    return raw ? this.parsePasswordResetRecord(raw) : null;
  }

  private parsePasswordResetRecord(raw: string): PasswordResetRecord | null {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isPasswordResetRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** A user may reset only while active and after finishing registration. */
  private async findResettableUser(userId: string) {
    const user = await this.prisma.client.user.findUnique({
      where: { id: BigInt(userId) },
      select: { id: true, email: true, isActive: true, password: true },
    });
    return user && user.isActive && user.password ? user : null;
  }

  private async findValidInvitation(token: string) {
    const invitationTokenHash = hashLinkToken(token);

    const user = await this.prisma.client.user.findUnique({
      where: { invitationTokenHash },
      include: { userRole: true },
    });

    if (
      !user ||
      !user.invitationExpiresAt ||
      user.invitationExpiresAt.getTime() <= Date.now()
    ) {
      throw new GoneException('Password setup link has expired.');
    }

    return user;
  }
}
