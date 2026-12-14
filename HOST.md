# Tested LearnHarness development host

The exact test base was LearnHarness upstream main at [`b7e133f7cd89beec2000abd5f5a6d512750fee02`](https://github.com/amosblomqvist/learnharness/tree/b7e133f7cd89beec2000abd5f5a6d512750fee02), with these implementation commits applied in order. This base already has the registered side-panel and selection-action APIs. The official v0.8.0 tag does not.

| API change | Public implementation commits, oldest first |
| --- | --- |
| [#1401](https://github.com/amosblomqvist/learnharness/pull/1401), assistant-answer actions | [`8043ef6d`](https://github.com/amosblomqvist/learnharness/commit/8043ef6d), [`07d0f0ff4559ba4b49ef3118cd6b8ef9672ead79`](https://github.com/amosblomqvist/learnharness/pull/1401/commits/07d0f0ff4559ba4b49ef3118cd6b8ef9672ead79) |
| [#1423](https://github.com/amosblomqvist/learnharness/pull/1423), selection Markdown | [`c7c0eb817cce3ad874f3f52cc436a7dd2b8cfcf2`](https://github.com/amosblomqvist/learnharness/pull/1423/commits/c7c0eb817cce3ad874f3f52cc436a7dd2b8cfcf2) |
| [#1424](https://github.com/amosblomqvist/learnharness/pull/1424), managed session data | [`edd8dd019822bc80979c04f0b36b9ef60dcd1e37`](https://github.com/amosblomqvist/learnharness/pull/1424/commits/edd8dd019822bc80979c04f0b36b9ef60dcd1e37) |

Use a detached test checkout, not a working profile:

```sh
git clone https://github.com/amosblomqvist/learnharness.git learnharness-preview
cd learnharness-preview
git fetch origin refs/pull/1401/head:refs/remotes/origin/pr-1401 refs/pull/1423/head:refs/remotes/origin/pr-1423 refs/pull/1424/head:refs/remotes/origin/pr-1424
git switch --detach b7e133f7cd89beec2000abd5f5a6d512750fee02
git cherry-pick 8043ef6d 07d0f0ff4559ba4b49ef3118cd6b8ef9672ead79 c7c0eb817cce3ad874f3f52cc436a7dd2b8cfcf2 edd8dd019822bc80979c04f0b36b9ef60dcd1e37
```

Resolutions used in the test checkout:

- During `8043ef6d`, keep the PR's assistant-answer controls and let the existing newer citation code determine the rendered passage ID: `const jumpId = sourceTextJumpId(part, sourceTextParts)` with `id={jumpId ? messageAnchorId(jumpId) : undefined}` on the passage.
- During `c7c0eb81`, add the PR's optional `readonly markdown?: string` to `PluginSelection` in `src/core/plugins.ts` while keeping the base's documentation for `text`.
- For conflicts in the generated coverage line in `docs/plugin-api/README.md`, keep the existing line. The line does not affect the runtime or the standalone SDK generator. Stage each resolved file, then `git cherry-pick --continue`.
- Install the host's dependencies and follow its development instructions. To regenerate this release's SDK from this combined checkout, use `node scripts/build-plugin-types.mjs /path/to/cheat-sheets/.sdk`.

The app API does not expose a flag for #1423. The plugin refuses to write unformatted selections, even if a partial development build supplies the other contracts. It rejects activation without managed storage, native companion and selection registration, or the assistant-answer placement. The manifest's `minAppVersion` is only a minimum version, not a compatibility guarantee.

After building the plugin ZIP, run these optional checks from the combined checkout:

```sh
node --import tsx --test /absolute/path/to/cheat-sheets/scripts/check-host.mjs
node --import tsx --test /absolute/path/to/cheat-sheets/scripts/check-host-ui.mjs
```

The host check uses the real installer and session-deletion route with temporary data and a synthetic catalog response. It makes no real catalog submission. The UI check uses real host React components and selection routing with synthetic messages and a test transport. To verify the stock server rejects the ZIP, run `check-host.mjs` from LearnHarness v0.8.0 with `CHEAT_SHEETS_STOCK=1`.
