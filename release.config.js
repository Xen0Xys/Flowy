// semantic-release configuration, run by .github/workflows/release.yml after the CI passes on a push.
// A JS file rather than .releaserc.json: stable releases (main) are created as GitHub drafts so their notes
// can be edited before publishing, while betas (next) are published right away.
const isStable = process.env.GITHUB_REF_NAME === "main";

export default {
    branches: ["main", {name: "next", prerelease: "beta"}],
    tagFormat: "v${version}",
    plugins: [
        ["@semantic-release/commit-analyzer", {preset: "conventionalcommits"}],
        ["@semantic-release/release-notes-generator", {preset: "conventionalcommits"}],
        ["@semantic-release/exec", {prepareCmd: "bun scripts/sync-versions.ts ${nextRelease.version}"}],
        [
            "@semantic-release/git",
            {
                assets: ["package.json", "server/package.json", "web/package.json"],
                message: "chore(release): ${nextRelease.version}\n\n${nextRelease.notes}",
            },
        ],
        ["@semantic-release/github", {draftRelease: isStable}],
    ],
};
