# Publishing

`.github/workflows/publish.yml` publishes to npm from `main` with OIDC Trusted
Publishing. Its comments explain how it works. This file has the manual steps.

## Release

1. For an `@sapiom/mcp` release, refresh the bundled authoring primer and commit
   the result. The script changes nothing when the file already matches
   production. Do not wire it into `prepublishOnly`: publishing must not fetch
   the network.
   ```bash
   node scripts/mcp-instructions-snapshot.mjs
   ```
2. Add a changeset to each change PR with `pnpm changeset`. Merging to `main`
   opens or updates the **"chore: version packages"** PR.
3. Merge that PR to publish. If GitHub asks for an `npm-publish` approval,
   approve or reject it before you merge the next version PR: GitHub can cancel
   the older waiting run, and its versions are then never published.

## First publish of a new package

A Trusted Publisher can only be configured for a package that exists on npm, so
the first publish is manual. Until then the `publish` job fails with an E404 on
the new package, after it publishes the others.

1. Merge the version PR, then build from `main`:
   ```bash
   git checkout main && git pull
   pnpm install --frozen-lockfile && pnpm build
   ```
2. Pack with `pnpm`, which rewrites `workspace:*` to real versions. A bare
   `npm publish` from source ships an uninstallable package. Publish
   dependencies first.
   ```bash
   cd packages/<name>
   pnpm pack
   npm publish sapiom-<name>-<version>.tgz --access public
   ```
   npm requires 2FA: approve in the browser link with a security key, or pass
   `--otp=<code>`. A new package can return 404 for several minutes after a
   successful publish.
3. On npmjs.com, open the package, then **Settings > Trusted Publisher > Add**:
   GitHub Actions, repository `sapiom/sapiom-js`, workflow `publish.yml`,
   environment `npm-publish`.
4. Verify:
   ```bash
   npm view @sapiom/<name>@<version> dependencies # no workspace:*
   cd "$(mktemp -d)" && npm init -y && npm install @sapiom/<name>@<version>
   ```

## Repair a broken version

npm versions are immutable. Publish a correct patch, then deprecate the bad one:

```bash
npm deprecate @sapiom/<name>@<bad-version> "Broken: <reason>. Use <good-version>+"
```

## Manually re-running the Publish workflow

Safe at any time: it only ships versions that are not on npm. Dispatch from
`main` only.

```bash
gh workflow run publish.yml --ref main
```

If npm publication succeeded but the MCP registry step failed, fix the registry
metadata on `main`, then explicitly retry registration of the current MCP version:

```bash
gh workflow run publish.yml --ref main -f publish_mcp_registry=true
```

This still skips npm versions that are already published and uses the workflow's
GitHub OIDC login for the MCP registry. Leave the input off for ordinary reruns;
only request registration when the current MCP version is missing from the registry.

## Release pipeline protections

The guarantees live in repository and npm settings, not in workflow YAML: anyone
who can push a branch can edit a workflow file on it. Keep these settings in
place and recreate them from here if they are ever lost. Reviewer ids come from
`gh api users/<login> --jq .id`.

1. **`npm-publish` environment**: `main` only, required reviewers, no admin bypass.

   ```bash
   gh api -X PUT repos/sapiom/sapiom-js/environments/npm-publish --input - <<'JSON'
   {"reviewers":[{"type":"User","id":<reviewer id>}],"prevent_self_review":false,
    "can_admins_bypass":false,
    "deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
   JSON
   gh api -X POST repos/sapiom/sapiom-js/environments/npm-publish/deployment-branch-policies \
     -f name=main -f type=branch
   ```

   Create the environment before a workflow names it. GitHub creates a missing
   environment on first use with no protection.

2. **No repository-level `NPM_TOKEN`.** Repository secrets reach every branch's
   workflow runs. Check the names with
   `gh api repos/sapiom/sapiom-js/actions/secrets --jq '.secrets[].name'`.

3. **npm**: each public package has exactly one Trusted Publisher, with
   environment `npm-publish` (see above). Optionally set Publishing access to
   "Require two-factor authentication and disallow tokens", which leaves trusted
   publishing working.
