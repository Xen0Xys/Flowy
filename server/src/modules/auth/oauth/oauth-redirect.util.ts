const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const FORBIDDEN_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "blob:", "about:"]);

function parse(uri: string): URL | null {
    try {
        return new URL(uri);
    } catch {
        return null;
    }
}

function isLoopback(url: URL): boolean {
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Redirect URIs a client may register: https, http on loopback for native apps, or a private-use
 * scheme (`cursor://...`). Never a fragment.
 */
export function isAcceptableRedirectUri(uri: string): boolean {
    if (uri.length > 2048) return false;
    const url = parse(uri);
    if (!url || url.hash) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:") return isLoopback(url);
    return !FORBIDDEN_SCHEMES.has(url.protocol) && /^[a-z][a-z0-9+.-]*:$/.test(url.protocol);
}

/**
 * Where the consent screen says the browser goes. An app scheme is shown whole: the host of
 * `evil-app://claude.ai/cb` names nobody.
 */
export function displayedRedirect(uri: string): string {
    const url = new URL(uri);
    return url.protocol === "https:" || url.protocol === "http:" ? url.host : uri.split("?")[0];
}

/** Exact match, except the port of loopback URIs which native apps pick at run time (RFC 8252 §7.3). */
export function redirectUriMatches(registered: string[], candidate: string): boolean {
    if (registered.includes(candidate)) return true;
    const url = parse(candidate);
    if (!url || !isLoopback(url)) return false;
    return registered.some((entry) => {
        const allowed = parse(entry);
        if (!allowed || !isLoopback(allowed)) return false;
        return allowed.hostname === url.hostname && allowed.pathname === url.pathname && allowed.search === url.search;
    });
}
