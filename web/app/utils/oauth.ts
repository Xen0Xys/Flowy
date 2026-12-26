export const OAUTH_CONSENT_PATH = "/oauth/consent";
const OAUTH_RETURN_STORAGE_KEY = "flowy_oauth_return";
/** Lifetime of an authorization request on the server (`OAUTH_REQUEST_TTL_MS`). */
const OAUTH_RETURN_TTL_MS = 10 * 60 * 1000;

function isConsentTarget(target: string): boolean {
    if (!target.startsWith(OAUTH_CONSENT_PATH)) return false;
    const next = target.charAt(OAUTH_CONSENT_PATH.length);
    return next === "" || next === "#" || next === "?";
}

/** Keeps the consent URL (its fragment carries the request id) across the login screens of this tab. */
export function rememberOAuthReturn(target: string): void {
    if (!isConsentTarget(target)) return;
    try {
        sessionStorage.setItem(OAUTH_RETURN_STORAGE_KEY, JSON.stringify({target, savedAt: Date.now()}));
    } catch {
        // Storage disabled: the user restarts the connection from the AI client.
    }
}

/** Returns and forgets the consent URL saved before login, if any and unless its request has expired. */
export function takeOAuthReturn(): string | null {
    try {
        const saved = sessionStorage.getItem(OAUTH_RETURN_STORAGE_KEY);
        sessionStorage.removeItem(OAUTH_RETURN_STORAGE_KEY);
        if (!saved) return null;
        const {target, savedAt} = JSON.parse(saved) as {target: string; savedAt: number};
        return isConsentTarget(target) && Date.now() - savedAt < OAUTH_RETURN_TTL_MS ? target : null;
    } catch {
        return null;
    }
}
