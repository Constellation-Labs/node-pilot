---
name: publish-release
description: >-
  Release @constellation-network/node-pilot to npm across all networks
  (mainnet, testnet, intnet). Use when asked to publish, cut a release, ship a
  version, or "bump the version and publish to all networks." Covers the
  version-bump + multi-dist-tag publish loop, the apps/health-check sub-flow,
  and authoring the migration needed when a change must reach the Docker image.
  The agent preps, dry-runs, and verifies; the human runs every npm publish.
---

# Publish a node-pilot release

This skill drives a release of the `cpilot` CLI to npm. Each network is a
separate npm **dist-tag** (`latest`=mainnet, `testnet`, `intnet`), and a node's
installed CLI self-updates from its matching tag. "Update all networks" means
publishing the new version under each tag.

## The one rule

**You (the agent) never run `npm publish`.** The maintainer's npm auth flow is
interactive, so publishing is theirs. Your job each step is:

> set the version → run `npm publish … --dry-run` → **stop and ask the user to
> run the publish** → wait for "done" → verify with `npm view`.

If you try to publish yourself you'll hit a misleading `E404` (npm masking a
`401`) and waste cycles. Prep and verify only.

## Step 0 — Build context

Read `references/assess-state.md` and run every command in it. Then report back,
in a few lines: npm auth status, current published versions per dist-tag, git
state, and **what changed since the last release** classified by path.

Start from an up-to-date `main` with **no _unrelated_ uncommitted changes**.
Two kinds of dirt are expected and fine: the `package.json` `"version"` you'll
edit during the publish loop, and the `README.md` that `prepack` regenerates.
If there's other uncommitted work, stop and sort it out first.

## Step 1 — Decide the release

Consult `references/release-decisions.md` and decide, out loud, for the user to
confirm:

- **Which networks** to publish (default: mainnet, testnet, intnet).
- **The version number** and whether it's **patch vs minor** — this hinges on
  *what changed*. CLI-only (`src/`) reaches nodes via self-update (patch is
  fine). A change inside the **image** (`projects/hypergraph/**`, the
  `Dockerfile`, or the health-check pin) does **not** reach running nodes
  without a **minor bump + a migration** (see Step 3).
- **Did `apps/health-check` change?** → Step 2 first.
- **Is a migration required?** → Step 3.

Pause for the user to confirm version + scope before publishing anything.

## Step 2 — Health-check sub-flow (only if `apps/health-check` changed)

`@constellation-network/node-pilot-health-check` is a **separate package** baked
into the Tessellation image at build time. If it changed:

1. Bump `apps/health-check/package.json`. Then **STOP and hand off** — same rule
   as Step 4, the user runs the publish: `cd apps/health-check && npm run pub`.
   Confirm with `npm view @constellation-network/node-pilot-health-check version`.
2. Bump the pin in `projects/hypergraph/Dockerfile`
   (`npm install -g "@constellation-network/node-pilot-health-check@<new>"`).
3. Because the image must rebuild for this to reach nodes, a **migration is
   required** (Step 3). See `references/release-decisions.md` → "Health-check".

## Step 3 — Code prep (only if a migration is needed)

When the release must rebuild the node image (Dockerfile / health-check /
embedded files changed), author a migration so nodes actually pick it up.
Follow `references/release-decisions.md` → "Authoring a migration", then:

1. `npm run build` and `npm test` (or the focused `check-network` test).
2. Branch off `main`, commit, open a PR, and **wait for it to merge**.
3. `git checkout main && git pull` so the publish builds from the merged code.

Skip this entire step for a CLI-only (`src/`-only) release.

## Step 4 — Publish loop

Once before the loop (even for a CLI-only release that skipped Step 3), run
`npm run build && npm test` to confirm the release compiles and tests pass —
`prepack` builds on publish but does **not** run tests.

Order matters: **testnet → intnet → mainnet LAST** (smallest blast radius first;
mainnet sets `latest`). For each network:

1. Set `package.json` `"version"` to that network's string
   (`references/release-decisions.md` has the table).
2. Dry-run to validate: `npm publish --access public [--tag <tag>] --dry-run`.
   Confirm the printed `version:` and `tag:` are right, and that `dist/` carries
   your change (the dry-run's `prepack` rebuilds it).
3. **STOP.** Tell the user the exact command to run:
   - testnet → `npm run pub:testnet`
   - intnet → `npm run pub:intnet`
   - mainnet → `npm run pub:mainnet`
   Flag the mainnet one: it sets `latest`, so every mainnet node self-updates
   within ~5 min and (if a migration shipped) does a rolling rebuild + restart.
4. After the user says "done", verify:
   `npm view @constellation-network/node-pilot@<tag> version`.
5. Move to the next network. Offer a soak pause before mainnet if the user wants
   to watch testnet/intnet first.

(devnet has its own `pub:devnet` tag but is out of scope here; only touch it if
the user explicitly asks.)

## Step 5 — Verify

`npm view @constellation-network/node-pilot dist-tags` — confirm
`latest`, `testnet`, and `intnet` all show the new version. Heads-up on the
ETARGET propagation lag (see release-decisions "Gotchas"): the first node
auto-update may 404 for ~1–5 min, then self-heals.

The `package.json` version is now left at whatever the last (mainnet) publish
set it to. Leaving it at the plain version is conventional. Committing the
version/README back to `main` is a separate task and out of scope here — mention
it to the user rather than doing it as part of publishing.
