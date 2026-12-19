import {readFileSync} from "node:fs";
import {resolve} from "node:path";

export interface AppInfo {
    name: string;
    version: string;
}

let cached: AppInfo | undefined;

/** Read `name` and `version` from `<dir>/package.json`, `unknown` when unreadable. */
export function readAppInfo(dir: string): AppInfo {
    try {
        const pkg = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf-8")) as Partial<AppInfo>;
        return {name: pkg.name ?? "unknown", version: pkg.version ?? "unknown"};
    } catch {
        return {name: "unknown", version: "unknown"};
    }
}

/**
 * Name and version of the running server, read once from the `package.json` of the working
 * directory (the `server/` workspace in dev, `/usr/src/app` in the Docker image).
 */
export function appInfo(): AppInfo {
    cached ??= readAppInfo(process.cwd());
    return cached;
}

// Bun.build inlines the literal `process.env.NODE_ENV` at build time; reading it through a function
// keeps it a runtime value, so one image can run in any environment. Not a cached alias: tests swap
// the whole `process.env` object.
function runtimeEnv(): NodeJS.ProcessEnv {
    return process.env;
}

/** `NODE_ENV` as seen at runtime (never inlined by the bundler). */
export function nodeEnv(): string {
    return runtimeEnv().NODE_ENV ?? "production";
}

export function isProduction(): boolean {
    return nodeEnv() === "production";
}

export function isDevLike(): boolean {
    const env = nodeEnv();
    return env === "development" || env === "test";
}
