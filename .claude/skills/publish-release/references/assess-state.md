# Assessing release state

Run these before deciding anything. Report the results back concisely; don't
proceed past a dirty tree, stale `main`, or broken auth.

## 1. npm auth

```bash
npm whoami
```

- Expect a username (the maintainer's, e.g. `ffox77`).
- A `401 Unauthorized` means the token is missing/expired. The user must
  re-auth before any publish. **Gotcha:** when unauthenticated, a scoped-package
  `npm publish` fails with a misleading `404 Not Found` (npm masks the 401 on
  the `PUT`), *not* a 401 — so always check `whoami` first.

Confirm the user actually has publish rights:

```bash
npm access list collaborators @constellation-network/node-pilot
```

Look for the user with `read-write`.

## 2. Currently published versions

```bash
npm view @constellation-network/node-pilot dist-tags
```

This is the source of truth for "where each network is now". You'll compare the
new version against these. Example:

```
latest:  0.25.1      # mainnet
testnet: 0.25.1-testnet
intnet:  0.25.1-intnet
devnet:  0.24.0-devnet.2     # out of scope
omegatest: 0.14.0-omegatest.1 # stale / deprecated, no pub script
```

## 3. Git state

```bash
git branch --show-current     # publish from: main
git status -sb                # no UNRELATED uncommitted changes
git log --oneline -8
```

Publish from an up-to-date `main`: `git checkout main && git pull --prune`.
Expected, non-blocking dirt: a modified `README.md` (prepack regenerates it) and
the `package.json` `"version"` you'll edit during the publish loop. Any *other*
uncommitted work should be resolved before starting. If a migration/code-prep
PR is in flight (Step 3), it must be merged into `main` first — you publish from
the merged code, not a feature branch.

## 4. What changed since the last release — and why it matters

This classification drives the patch-vs-minor + migration decision in
`release-decisions.md`. Releases are **not git-tagged**, so find the last
release commit by its bump message, then diff:

```bash
git log --oneline --grep="[Bb]ump version" -1   # the last release commit
git diff --stat <that-sha>..HEAD                 # what changed since
```

(If no bump commit is found, fall back to reviewing the PRs merged since the
last version on npm.) Bucket the changed paths:

| Changed paths | Reaches nodes via | Implication |
|---|---|---|
| `src/**` only (the CLI) | npm self-update of the global package | **CLI-only** — a patch bump is enough; no migration. |
| `projects/hypergraph/**`, `Dockerfile`, `apps/health-check/**` | rebuilt Docker **image** | **Image change** — needs a **minor bump + migration**, or it never reaches running nodes. |
| `src/services/migration-service.ts` (new entry) | the migration runner | Confirms an image rebuild is being shipped intentionally. |

State the verdict explicitly, e.g. "CLI-only → patch, no migration" or
"Dockerfile + health-check changed → minor + migration required."
