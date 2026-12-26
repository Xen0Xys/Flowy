import {useAuthStore} from "~/stores/auth.store";
import {useUserStore} from "~/stores/user.store";
import {OAUTH_CONSENT_PATH, rememberOAuthReturn} from "~/utils/oauth";

export default defineNuxtRouteMiddleware(async (to) => {
    const publicPaths = ["/auth/login", "/auth/register", "/auth/mfa", "/auth/sso/complete"];
    const isPublic = publicPaths.includes(to.path) || to.path.startsWith("/auth/sso/");

    const authStore = useAuthStore();
    try {
        authStore.loadFromStorage();
    } catch {
        // ignore
    }

    const userStore = useUserStore();

    if (isPublic) {
        // Bounce an already-authenticated user (with a loaded profile and no MFA
        // in flight) home so they cannot land back on /auth/* by bookmark or
        // back-button. Requiring a loaded profile prevents a stale token in the
        // cookie from ping-ponging the user between /auth/login and /.
        if (
            authStore.isAuthenticated &&
            !authStore.hasMfaChallenge &&
            userStore.getUser &&
            to.path.startsWith("/auth/")
        ) {
            return navigateTo("/");
        }
        return;
    }

    if (to.path.startsWith("/_")) return;

    const nuxtApp = useNuxtApp();
    const leaveConsent = () => {
        rememberOAuthReturn(to.fullPath);
        // The server rendered the consent page: hydrating the login page over it would keep its layout.
        return navigateTo("/auth/login", {external: nuxtApp.isHydrating, replace: true});
    };

    if (!authStore.isAuthenticated) {
        if (to.path === OAUTH_CONSENT_PATH) {
            // The request id lives in the URL fragment, which only the browser sees: let the client
            // run of this middleware save it before redirecting.
            if (import.meta.server) return;
            return leaveConsent();
        }
        return navigateTo("/auth/login");
    }

    try {
        if (!userStore.getUser) {
            await userStore.fetchProfile();
        }
    } catch {
        authStore.logout();
        if (to.path === OAUTH_CONSENT_PATH) {
            // Same as above: only the browser can save the request id.
            if (import.meta.server) return;
            return leaveConsent();
        }
        return navigateTo("/auth/login");
    }

    // The consent screen needs no family: sending the user to onboarding would lose the request.
    if (!userStore.hasFamily && to.path !== OAUTH_CONSENT_PATH) {
        if (!to.path.startsWith("/onboarding")) {
            return navigateTo("/onboarding");
        }
    }
});
