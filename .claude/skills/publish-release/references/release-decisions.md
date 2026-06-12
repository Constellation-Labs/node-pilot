# Release decisions

The judgment calls that shape a release. Work through these after assessing
state, and state your conclusions for the user to confirm before publishing.

## Version ↔ dist-tag mapping

`checkNodePilot.compareVersions` (`src/checks/check-pilot.ts`) parses the version
*suffix* to pick which dist-tag a node updates from. So each network is
published as a **distinct version string** — npm will not let you republish the
same version, and the suffix is what routes it.

| Network | dist-tag | version string for X.Y.Z | pub script |
|---|---|---|---|
| mainnet | `latest` | `X.Y.Z` (plain) | `npm run pub:mainnet` |
| testnet | `testnet` | `X.Y.Z-testnet` | `npm run pub:testnet` |
| intnet | `intnet` | `X.Y.Z-intnet` | `npm run pub:intnet` |

Set `package.json` `"version"` to the matching string immediately before each
network's publish. The committed value on `main` is conventionally the plain
mainnet version.

**Source of truth:** `npm view … dist-tags` tells you where each network *is*
now — base the new version on that. The `package.json` `"version"` is just a
transient working value you overwrite before each publish; don't read "current
release" from it.

## Patch vs minor — the core decision

It comes down to *what changed* (from `assess-state.md`):

- **CLI-only change (`src/**`)** → the global npm package self-updates on the
  node; the new code runs directly. A **patch** bump (`X.Y.Z+1`) is sufficient,
  and no migration is needed.
- **Image change (`Dockerfile`, `apps/health-check`, `projects/hypergraph/**`)**
  → the Tessellation image is built from the embedded project; a version bump
  alone updates the CLI but **does not rebuild the image**, so the change never
  reaches running nodes. You need a **minor** bump *and* a migration (below).

Why minor specifically: `check-pilot.ts` only runs `projectHelper.upgradeHypergraph()`
(re-copy the embedded `projects/hypergraph` over the node's project dir) when the
major or minor differs (`hasMajorMinorChange`). A patch skips it.

## Authoring a migration (image-changing releases)

The migration is what guarantees the new embedded files are copied **and** the
image is rebuilt. Add an entry to the `migrations` map in
`src/services/migration-service.ts`:

```ts
'0.25.0-0': {
    description: 'rebuild the node image to pick up <what changed>',
    requiresNodeRestart: true,
    async run() {
        // Re-copy the bundled hypergraph project so the rebuild that follows
        // (driven by requiresNodeRestart) bakes in the new Dockerfile/scripts.
        projectHelper.upgradeHypergraph();
    }
}
```

Key details:

- **The `-0` prerelease key trick.** Key it `X.Y.Z-0`. A numeric prerelease
  sorts *below* every `X.Y.Z-*` tag (`0` < `testnet`/`intnet`) and below the
  plain `X.Y.Z` release, so the runner's `gt(last, key) && lte(key, current)`
  window fires the migration on **every** network. Match the `<minor>.0-0` of
  the release (e.g. a `0.25.x` release uses `0.25.0-0`).
- `requiresNodeRestart: true` makes the runner leave the cluster, stop the node,
  run `run()`, then `dockerService.dockerBuild()` + restart — the rebuild bakes
  in the change.
- **`dockerBuild` only runs if the node was running** when the migration fires
  (`wasRunning` guard). A stopped node gets the files copied but rebuilds on its
  next start.
- `upgradeHypergraph()` is **idempotent** and also runs once via
  `check-pilot.ts` on the major/minor bump — running it again in the migration
  is harmless and matches the existing `0.24.0-0` pattern.
- A patch re-publish (e.g. `0.25.0 → 0.25.1`) does **not** re-fire a `0.25.0-0`
  migration for nodes already on `0.25.0-*` (same minor, key already passed), so
  there's no double rebuild on hotfixes.

## Health-check sub-flow

`@constellation-network/node-pilot-health-check` (in `apps/health-check/`) is a
separate package, installed *inside* the Tessellation image via
`projects/hypergraph/Dockerfile`. To ship a change to it:

1. Bump `apps/health-check/package.json` version; **the user** publishes it:
   `cd apps/health-check && npm run pub`. Verify:
   `npm view @constellation-network/node-pilot-health-check version`.
2. Update the pin in `projects/hypergraph/Dockerfile`:
   `RUN npm install -g "@constellation-network/node-pilot-health-check@<new>"`.
3. This is an **image change** → minor bump + migration (above) so nodes rebuild
   and actually pick up the new health-check.

## Gotchas

- **Mainnet last.** Publish testnet → intnet → mainnet. Mainnet sets `latest`
  (any plain `npm i -g` gets it) and triggers a rolling update/rebuild across
  all mainnet validators. Offer a soak window first.
- **ETARGET propagation lag.** Right after publish, a node's first auto-update
  can `ETARGET` / 404 for ~1–5 min while the npm CDN reconciles the new
  version/dist-tag. It self-heals on the next update cycle — don't chase it.
- **`prepack` regenerates README + manifest.** `npm publish` auto-runs
  `npm run build && oclif manifest && oclif readme`. Don't hand-edit the
  `<!-- commands -->` block in `README.md`; the version-string churn there after
  publishing is expected.
- **Dry-run is free.** Always `npm publish … --dry-run` first to confirm the
  `version:`/`tag:` and that the change is in the freshly-built `dist/`.
- **No un-publish / re-publish.** A published version string is permanent and
  can't be reused. If a published release is bad, you can't fix it in place —
  bump to the next patch (e.g. `0.25.0 → 0.25.1`) and publish the fix as a new
  version across the tags (this is the hotfix path).
