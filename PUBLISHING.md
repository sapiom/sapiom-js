# Publishing

Publishing is **automated**. The `Publish` workflow
(`.github/workflows/publish.yml`) runs on every push to `main` and publishes to
npm via **OIDC Trusted Publishing** — no long-lived `NPM_TOKEN`, no interactive
2FA in CI. You normally never run a publish command by hand.

The one exception is the **first-ever publish of a brand-new package**, which
CI cannot do (see [Bootstrapping a new package](#bootstrapping-a-new-package)).

> **`@sapiom/langchain` and `@sapiom/langchain-classic` are no longer
> maintained and are not published.** Both are `"private": true`, so
> `changeset publish` skips them (it only considers non-private packages) and
> `npm`/`pnpm` refuse them outright. They stay in the workspace and are still
> built and tested by `-r` — this stops them SHIPPING, nothing else. npm keeps
> serving the last release, 0.5.0.
>
> This note previously claimed they were "quarantined out of the workspace (see
> `pnpm-workspace.yaml`)". That was true from 2026-06-16 until 2026-07-08, when
> the exclusions were removed. For the three weeks after, the two packages were
> live in the release flow with no Trusted Publisher configured — so every
> `Publish` run failed on them with `ENEEDAUTH` while this note said they were
> not published by this flow at all, which is a large part of why a red job went
> unexamined. If they are ever revived, the fix is to drop `"private"` AND
> configure a Trusted Publisher for each on npmjs.com; both already exist there,
> so no manual bootstrap publish is needed.

## Desktop installers are a separate flow

`@sapiom/harness-desktop` is `private` and never goes to npm. It ships as signed
installers attached to a GitHub Release by
`.github/workflows/desktop-release.yml`, on its own tag namespace so it can never
trigger the npm publish above:

| Tag             | Release     | Update channel        |
| --------------- | ----------- | --------------------- |
| `v1.2.3`        | final       | `latest` — every user |
| `v1.2.3-beta.1` | pre-release | `beta` — testers only |

Bump `packages/harness-desktop/package.json` **first**: the tag must match it
exactly or the build fails, by design — that field names the artifacts and drives
auto-update. Installed apps then update themselves in place, so a release only
has to reach people once. Details and pitfalls, and how to cut a beta:
`packages/harness-desktop/AGENTS.md`.

To cut a final release:

1. Merge the "chore: version packages" PR (see the normal flow below). It bumps
   the desktop version. A change only in `@sapiom/harness` also bumps
   `@sapiom/harness-desktop`; add an explicit `@sapiom/harness-desktop` changeset
   when the desktop changelog should describe the change. Do not edit the version
   PR by hand: every push to `main` regenerates it.
2. Tag that version on `main`. The tag push is the release trigger, and only
   organization owners can push `v*` tags:
   ```bash
   git fetch origin main
   v=$(git show origin/main:packages/harness-desktop/package.json | node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).version")
   git tag "v$v" origin/main && git push origin "v$v"
   ```
   If that tag already exists, the version is not bumped yet.
3. Approve the `desktop-release` environment on the workflow run. macOS
   notarization can take about 35 minutes.

A manual run of `desktop-release.yml` from `main` builds the installers without
publishing a release.

## The normal flow (automated)

0. **For an `@sapiom/mcp` release, refresh the bundled authoring primer first.**
   The server's `instructions` on the MCP `initialize` handshake are fetched
   live, then read from a last-known-good cache, then taken from a snapshot
   compiled into the package. That snapshot
   (`packages/mcp/src/instructions.generated.ts`) is generated from the
   production endpoint, never hand-edited:
   ```bash
   node scripts/mcp-instructions-snapshot.mjs   # or --api-url <url>
   ```
   Commit the regenerated file (the script is a no-op when it already matches).
   Do not wire this into `prepublishOnly` — publishing must not fetch the
   network.
1. **In your change PR, add a changeset** describing the bump:
   ```bash
   pnpm changeset        # pick package(s) + bump type, write summary
   ```
   Commit it and merge the PR.
2. Merging to `main` makes the `Release PR` workflow open (or update) a
   **"chore: version packages"** PR that applies the changeset: bumps
   `package.json` versions, updates `CHANGELOG.md`, and deletes the changeset
   file.
3. **Merge that "version packages" PR.** The push to `main` triggers the
   `Publish` workflow; approve its `publish` job when GitHub asks (environment
   `npm-publish`), and it runs `pnpm changeset publish`. Because it goes
   through pnpm it resolves `workspace:*` to real version ranges, and it only
   publishes versions not already on npm — so it's a safe no-op on any push that
   isn't a version bump.

That's it. npm generates provenance attestations automatically under trusted
publishing.

### Prerequisites (already configured; here for reference)

- **A Trusted Publisher configured PER PACKAGE on npmjs.com**, pointing at repo
  `sapiom/sapiom-js`, workflow file `publish.yml` and environment `npm-publish`.
  Exactly one per package: npm accepts a token that matches any of them, so an
  extra publisher without the environment reopens publishing from any branch. A
  missing or mismatched trusted publisher is the usual cause of a publish
  **E404**, and the reason a brand-new package needs a manual first publish.
- The `publish` job runs in the **`npm-publish` environment** (`main` only,
  required reviewers). A read-only `check` job runs first; `publish` starts only
  when a public package version is missing from npm (or on a
  `publish_mcp_registry` dispatch), so a release push waits for one approval and
  ordinary pushes ask for none. A run waiting for approval holds the workflow's
  concurrency group: only the newest later run waits behind it (GitHub cancels
  older waiting ones), so approve or reject promptly. Approve the waiting
  publish before merging the next "chore: version packages" PR: a version whose
  run gets cancelled is never published, because the next run publishes only the
  versions on `main` at its own commit.
- Toolchain in the workflow: Node 24 and npm >= 11.5 (OIDC support) + pnpm 10+.
  `packageManager` in the root `package.json` must stay in sync.
- The job grants `id-token: write` so the runner can mint the short-lived OIDC
  token npm trades for publish auth.

## Bootstrapping a new package

OIDC trusted publishing has a catch-22: you can't configure a trusted publisher
for a package until the package exists on npm, but CI can only publish packages
that already have one. So the **first** publish of a new package is manual;
every publish after that is automated.

Symptom you'll see if you skip this: the `Publish` job fails on the new package
with an **E404**, _after_ successfully publishing the already-configured ones
(so the run is red but partially published).

### 1. Make sure the version-bump flow has run

The new package should already be versioned on `main` (its changeset merged and
the "version packages" PR merged), so its `package.json` has the version you
want to ship and `dist/` is buildable. Be on the merged commit:

```bash
git checkout main && git pull
pnpm install --frozen-lockfile
pnpm build
```

### 2. Pack with pnpm, then publish the tarball

**Always pack with `pnpm`** — it rewrites `workspace:*` deps to real version
ranges in the tarball. A bare `npm publish` from source does **not**, and ships
an uninstallable package (this is what broke `@sapiom/sandbox@0.8.1`).

```bash
cd packages/<new-package>
pnpm pack                         # produces sapiom-<name>-<version>.tgz with deps resolved
npm publish sapiom-<name>-<version>.tgz --access public
```

Publish in **dependency order** if several new packages depend on each other
(a dependency must be on npm before the package that needs it is installable).

#### Authenticating the manual publish

The `@sapiom` org requires 2FA to publish. Pick whichever you have:

- **Security key only (no authenticator app):** run `npm publish` **without**
  `--otp`. npm prints a browser link (`Authenticate your account at: …`);
  open it and approve with your security key. The `--otp=` flag does **not**
  apply — you have no way to type a TOTP code.
- **TOTP authenticator app (Authy/1Password/etc.):** pass a fresh 6-digit code
  with `--otp=<code>` (they rotate ~30s; if it expires, npm re-prompts).

> A successful publish prints `+ @sapiom/<name>@<version>`. In the npm debug log
> the authoritative signal is `http fetch PUT 200 …/@sapiom%2f<name>`. A
> brand-new package can take **several minutes** to become readable on the
> public registry (`npm view` / a registry GET returns 404 in the meantime) even
> though the `PUT 200` means it's committed — that read lag is normal and not a
> failure.

### 3. Configure the Trusted Publisher (so CI takes over)

Now that the package exists, on npmjs.com → the package → **Settings → Trusted
Publisher → Add**:

- Provider: **GitHub Actions**
- Repository: `sapiom/sapiom-js`
- Workflow filename: `publish.yml`
- Environment: `npm-publish`

Until the manual first publish lands, every push to `main` finds the new version
missing and asks for an `npm-publish` approval. Approving publishes any other
pending versions and fails with E404 on the new package; reject it when nothing
else is waiting to ship.

From here on, the package publishes automatically via the normal flow.

### 4. Verify

```bash
npm view @sapiom/<name>@<version> dependencies   # @sapiom/* deps must be real ranges, NOT workspace:*
npm view @sapiom/<name> dist-tags                # latest -> <version>

# clean-room install (the real test — catches unresolved workspace deps):
mkdir /tmp/itest && cd /tmp/itest && npm init -y >/dev/null
npm install @sapiom/<name>@<version>             # must resolve with no EUNSUPPORTEDPROTOCOL / UNMET
```

## If a broken version slipped out

npm versions are immutable and unpublishing locks the number for 24h, so the fix
is to publish the next patch correctly and deprecate the bad one:

```bash
npm deprecate @sapiom/<name>@<bad-version> "Broken: unresolved workspace dependency. Use <good-version>+"
```

## Manually re-running the Publish workflow

Safe at any time — `changeset publish` only ships versions not already on npm,
so a re-run is a no-op for everything currently published. Dispatch from `main`
only: the workflow refuses any other branch, and the `npm-publish` environment
would refuse it anyway.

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

2. **`desktop-release` environment**: same shape, admitting `v*` tags and `main`,
   and holding the five signing secrets as environment secrets
   (`packages/harness-desktop/scripts/mac-signing-secrets.sh` writes them there).

   ```bash
   gh api -X PUT repos/sapiom/sapiom-js/environments/desktop-release --input - <<'JSON'
   {"reviewers":[{"type":"User","id":<reviewer id>}],"prevent_self_review":false,
    "can_admins_bypass":false,
    "deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}
   JSON
   gh api -X POST repos/sapiom/sapiom-js/environments/desktop-release/deployment-branch-policies \
     -f name='v*' -f type=tag
   gh api -X POST repos/sapiom/sapiom-js/environments/desktop-release/deployment-branch-policies \
     -f name=main -f type=branch
   ```

   Both environments must exist before a workflow names them: GitHub creates a
   missing environment on first use, with no protection at all.

3. **No repository-level copies** of `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`,
   `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, and no `NPM_TOKEN`. Repository
   secrets reach every branch's workflow runs.
   `gh api repos/sapiom/sapiom-js/actions/secrets --jq '.secrets[].name'` must
   list none of them.

4. **`v*` tag ruleset**: only organization owners create, move or delete release
   tags.

   ```bash
   gh api -X POST repos/sapiom/sapiom-js/rulesets --input - <<'JSON'
   {"name":"release-tags","target":"tag","enforcement":"active",
    "conditions":{"ref_name":{"include":["refs/tags/v*"],"exclude":[]}},
    "rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"}],
    "bypass_actors":[{"actor_id":1,"actor_type":"OrganizationAdmin","bypass_mode":"always"}]}
   JSON
   ```

5. **npm**: each public package has exactly one Trusted Publisher, with
   environment `npm-publish` (see above). Optionally set Publishing access to
   "Require two-factor authentication and disallow tokens", which leaves trusted
   publishing working.

Order when setting this up from scratch: environments, environment secrets and
the ruleset first; then the workflow change that names the environments; then
the npm environment field (setting it earlier rejects the current workflow's
tokens); then delete the repository-level secrets.
