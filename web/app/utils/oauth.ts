export const OAUTH_CONSENT_PATH = "/oauth/consent";
const OAUTH_RETURN_STORAGE_KEY = "flowy_oauth_return";

function isConsentTarget(target: string): boolean {
    if (!target.startsWith(OAUTH_CONSENT_PATH)) return false;
    const next = target.charAt(OAUTH_CONSENT_PATH.length);
    return next === "" || next === "#" || next === "?";
}

/** Keeps the consent URL (its fragment carries the request id) across the login screens of this tab. */
export function rememberOAuthReturn(target: string): void {
    if (!isConsentTarget(target)) return;
    try {
        sessionStorage.setItem(OAUTH_RETURN_STORAGE_KEY, target);
    } catch {
        // Storage disabled: the user restarts the connection from the AI client.
    }
}

/** Returns and forgets the consent URL saved before login, if any. */
export function takeOAuthReturn(): string | null {
    try {
        const target = sessionStorage.getItem(OAUTH_RETURN_STORAGE_KEY);
        sessionStorage.removeItem(OAUTH_RETURN_STORAGE_KEY);
        return target && isConsentTarget(target) ? target : null;
    } catch {
        return null;
    }
}
