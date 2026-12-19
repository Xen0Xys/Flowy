import {readFileSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) {
    console.error("usage: bun scripts/sync-versions.ts <semver>");
    process.exit(1);
}

const targets = ["package.json", "server/package.json", "web/package.json"];

for (const rel of targets) {
    const abs = resolve(process.cwd(), rel);
    const pkg = JSON.parse(readFileSync(abs, "utf-8")) as Record<string, unknown>;
    pkg.version = version;
    writeFileSync(abs, `${JSON.stringify(pkg, null, 4)}\n`);
    console.error(`updated ${rel} -> ${version}`);
}
