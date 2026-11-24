/** LOS staff sessions (Redis). */
export const LOS_SESSION_TTL_SECONDS = 60 * 60 * 24;
export const LOS_SESSION_PREFIX = 'los:session:';
/** Redis set of a user's live session tokens — lets a password reset sign out every device. */
export const LOS_USER_SESSIONS_PREFIX = 'los:user-sessions:';

/** LOS forgot-password reset links (Redis). */
export const LOS_PASSWORD_RESET_TTL_MINUTES = 30;
export const LOS_PASSWORD_RESET_TTL_SECONDS = LOS_PASSWORD_RESET_TTL_MINUTES * 60;
/** `los:pwd-reset:<sha256(rawToken)>` → JSON `{ userId, expiresAt }`. */
export const LOS_PASSWORD_RESET_PREFIX = 'los:pwd-reset:';
/** `los:pwd-reset-user:<userId>` → active token hash, so a new request cancels the previous link. */
export const LOS_PASSWORD_RESET_USER_PREFIX = 'los:pwd-reset-user:';

/** Forgot-password request rate limits (fixed window). */
export const LOS_PASSWORD_RESET_RATE_WINDOW_SECONDS = 15 * 60;
export const LOS_PASSWORD_RESET_MAX_PER_EMAIL = 3;
export const LOS_PASSWORD_RESET_MAX_PER_IP = 10;
export const LOS_PASSWORD_RESET_RATE_EMAIL_PREFIX = 'los:pwd-reset-rl:email:';
export const LOS_PASSWORD_RESET_RATE_IP_PREFIX = 'los:pwd-reset-rl:ip:';

/** Same response whether or not the email belongs to an account — never reveal which emails exist. */
export const LOS_PASSWORD_RESET_REQUESTED_MESSAGE =
  'If an active account exists for this email, a password reset link has been sent.';
export const LOS_PASSWORD_RESET_EXPIRED_MESSAGE = 'Password reset link is invalid or has expired.';
