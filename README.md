# Session Cheat Sheets

Keep a separate Markdown cheat sheet for each Teaching or Practice session in [LearnHarness](https://github.com/amosblomqvist/learnharness). Open your notes beside the chat, collect a useful answer with one click, and export a copy for revision. The plugin does not make model calls.

I built this plugin from [JoaoLuz-pixel's original Cheat Sheets feature](https://github.com/amosblomqvist/learnharness/discussions/965#discussioncomment-20387674). Thank you, João, for the implementation and the idea of keeping notes with the lesson.

## Install the development preview

**The official LearnHarness app does not support this preview.** It needs a development build with these three Plugin API changes:

| LearnHarness PR | What the plugin uses |
| --- | --- |
| [#1423](https://github.com/amosblomqvist/learnharness/pull/1423) | Add selected passages as Markdown, preserving supported formatting. |
| [#1424](https://github.com/amosblomqvist/learnharness/pull/1424) | Keep notes and recovery drafts in host-managed storage for each session. |
| [#1401](https://github.com/amosblomqvist/learnharness/pull/1401) | Put a + button next to eligible tutor answers and add the clicked answer. |

The prerelease is not listed in Community plugins. The separate deletion callback (#1425) and plugin slash commands (#1400) are not required. The preview uses LearnHarness's native registered side panel. See [the tested development host](HOST.md) for exact revisions.

1. Download `session-cheat-sheets-0.4.1.zip` from the [v0.4.1 prerelease](https://github.com/LukasMRiedl/learnharness-cheat-sheets/releases/tag/v0.4.1), not GitHub's "Source code" archive.
2. In your compatible development build, use **Settings → Community plugins** to open its plugins folder. Close LearnHarness before extracting. The path should be `<plugins>/session-cheat-sheets/dist/manifest.json`, with no extra enclosing directory.
3. Reopen LearnHarness, refresh the list and enable **Session Cheat Sheets**. Community plugins run as trusted local code, not in a sandbox; review the source before enabling one.

For an update from an existing **managed-storage** build, export any important sheets, close LearnHarness, back up the plugin folder, and replace only `dist/`. Keep its sibling `data/`. This preview does not open, migrate, or delete standalone `data/sheets-v1/` records. Export notes from an older standalone build separately before switching.

## Use it

- In a Teaching or Practice session, choose **Cheat sheet** from the top bar or **More plugin actions**.
- Press **+** beside the settled answer you want to collect, or highlight a passage and choose **Add to cheat sheet**. If the host cannot reconstruct a particular selection as Markdown, nothing is saved. Try a smaller passage or the answer's + button.
- Use **Find** to search the sheet, the down arrow to jump to the end, and **Edit** or **Preview** to switch modes without losing your place.
- Use **More** to export Markdown, Word or PDF. PDF export is A4 and runs locally, with selectable prose, tables and code. Formulas use vector outlines and may not be selectable. Images become descriptions rather than being fetched for the PDF. For very long sheets or unsupported math, use Markdown instead.

## Your notes and drafts

The plugin keeps existing host-managed sheets and drafts in the same format. When a lesson is deleted through a compatible host, its managed notes and drafts are removed as well, even with the plugin disabled. The plugin does not upload data. LearnHarness renders Markdown previews, including linked content. Do not have separate server processes write to the same profile simultaneously.

Edits autosave. Keep the app open until **Saving** clears. A single note or draft can hold up to 2 MiB of UTF-8 Markdown; the host bounds the complete record including recovery drafts. If another window saved first, use **Download draft** to keep your version before you choose **Use saved version** and confirm. If saving and recovery are both unavailable, download your draft before leaving. Disable, Restricted mode and forced shutdown can discard unconfirmed edits.

## Build and test

Use Node.js 22.19 or newer. The bundled type-only SDK was generated from [the tested development host](HOST.md). The plugin does not import any host runtime modules.

```sh
npm ci
npm run typecheck
npm run package
npm test
```

The packaged ZIP and SHA-256 checksum are under `artifacts/`. For a test install, run `npm run install:local -- "<absolute plugins directory>"` in a disposable profile.

## Credits and license

Independent community project, not endorsed by LearnHarness. See [NOTICE.md](NOTICE.md) for attribution and modification history, [LEARNHARNESS-NOTICE.md](LEARNHARNESS-NOTICE.md) for the original notices, and [LICENSE](LICENSE) for AGPL-3.0-only. Bundled third-party licenses are included in `dist/assets/THIRD-PARTY-NOTICES.txt`.
