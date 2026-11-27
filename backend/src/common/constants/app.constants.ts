export const API_PREFIX = 'api';
export const SWAGGER_PATH = `${API_PREFIX}/docs`;
export const DEFAULT_PORT = 4000;
export const OTP_TYPE_CACHE_TTL_SECONDS = 300;
export const LOOKUP_CACHE_TTL_SECONDS = 3600;
/** Keep a disabled replica's pool open this long so in-flight queries can finish. */
export const REPLICA_DISCONNECT_GRACE_MS = 30_000;
