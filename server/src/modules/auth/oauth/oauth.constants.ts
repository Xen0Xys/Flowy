export const OAUTH_REQUEST_TTL_MS = 10 * 60 * 1000;
export const OAUTH_CODE_TTL_MS = 60 * 1000;
export const OAUTH_ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const OAUTH_REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Dynamically registered clients nobody authorized within this delay are purged. */
export const OAUTH_UNUSED_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
/** Client ID Metadata Documents are fetched again after this delay. */
export const OAUTH_METADATA_DOCUMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const OAUTH_METADATA_DOCUMENT_MAX_BYTES = 5 * 1024;
export const OAUTH_METADATA_DOCUMENT_TIMEOUT_MS = 5_000;

export const OAUTH_ACCESS_TOKEN_PREFIX = "flowy_at_";
export const OAUTH_REFRESH_TOKEN_PREFIX = "flowy_rt_";
