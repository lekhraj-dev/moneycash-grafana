import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isTurnstileLocalhostBypass, verifyTurnstileToken } from './turnstile.util';

@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  constructor(private readonly config: ConfigService) {}

  /** Reject the login before the password check when the widget token is missing or invalid. */
  async assertValid(token: string, remoteIp?: string): Promise<void> {
    if (isTurnstileLocalhostBypass(this.config.get<string>('TURNSTILE_LOCALHOST_BYPASS'))) {
      return;
    }

    const result = await verifyTurnstileToken({
      secret: this.config.get<string>('TURNSTILE_SECRET_KEY'),
      token,
      remoteIp,
    });

    if (result.ok) return;

    if (result.reason === 'not-configured') {
      this.logger.error('TURNSTILE_SECRET_KEY is not set');
      throw new ServiceUnavailableException('Captcha is not configured.');
    }

    if (result.reason === 'unavailable') {
      this.logger.warn(
        `Turnstile siteverify unavailable${result.errorCodes.length ? `: ${result.errorCodes.join(',')}` : ''}`,
      );
      throw new ServiceUnavailableException('Captcha verification is unavailable. Try again.');
    }

    this.logger.warn(`Turnstile rejected a login token: ${result.errorCodes.join(',') || 'unknown'}`);
    throw new BadRequestException('Captcha verification failed. Please try again.');
  }
}
