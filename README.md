# Session Cheat Sheets

Keep a separate Markdown cheat sheet for each Teaching or Practice session in [LearnHarness](https://github.com/amosblomqvist/learnharness). Look up a formula, jot down the step you keep forgetting, or take an A4 PDF to revision sessions. The plugin does not make model calls.

I built this plugin from [JoaoLuz-pixel’s original Cheat Sheets feature](https://github.com/amosblomqvist/learnharness/discussions/965#discussioncomment-20387674). Thank you, João, for the implementation and the idea of keeping notes with the lesson.

## Install

Requires LearnHarness **0.8.0** or later with Plugin API v1. Community plugins run as trusted local code, not in a sandbox. Review the source before enabling one.

- **From Community plugins:** If the plugin is listed in **Settings → Community plugins → Browse**, search for **Session Cheat Sheets**, install it and enable it.
- **From a GitHub release:** Download [the built ZIP](https://github.com/LukasMRiedl/learnharness-cheat-sheets/releases/latest) named `session-cheat-sheets-<version>.zip`, not GitHub’s “Source code” archive. Open the plugins folder from **Settings → Community plugins**. With the app closed, extract the archive so the path is `<plugins>/session-cheat-sheets/dist/manifest.json`, with no extra outer directory. Open LearnHarness, exit Restricted mode if you trust the plugin, refresh the list and enable it.

For a **manual update**, close LearnHarness, back up the plugin folder, and replace only `dist/`. Keep its sibling `data/`. Don’t install two copies under the same ID or mix manual and catalog-managed updates.

## Use it

Open a Teaching or Practice session. Choose **Cheat sheet** in the top bar or under **More plugin actions**.

- On **0.8.0**, the sheet opens over the session. Choose **Edit** to type or paste Markdown, **Preview** to read, and **×** or **Esc** to return to the lesson.
- On builds with the **side-panel API**, the sheet opens beside the lesson. If the **selection-action API** is present, select tutor text and choose **Add to cheat sheet**, even with the sheet closed. The plugin uses the host’s selection text unless it explicitly provides Markdown. Where supported, **Added · Open** takes you straight to the saved passage.

The sheet opens at the bottom. Scroll up freely and use the down arrow to jump back. **Find** searches the preview. Switch between Edit and Preview to stay near the same section. **More** exports the sheet:

| Format | Best for |
| --- | --- |
| Markdown | Keep the exact source or move it to another tool. |
| Word | Edit a document with headings, tables and formulas as text. |
| PDF | Print on A4 with selectable prose, tables and code. Formulas use vector outlines and may not be selectable. |

PDF export runs locally with bundled fonts. It uses image descriptions instead of fetching images. Write math with `$...$`, `$$...$$` or a fenced `math` block. Limits include 96 KiB of Markdown, eight table columns, 300 formulas of up to 1,024 characters each, and 80 pages. If the PDF renderer can’t represent a formula or character, use Markdown instead.

## Your notes and drafts

On stock LearnHarness, the plugin stores one local JSON record per session in `session-cheat-sheets/data/sheets-v1/`. The filename is based on a hash of the session ID, not its title. The data is not encrypted. It is not uploaded by the plugin. LearnHarness renders previews, including linked content. Don’t use several server processes to write to the same profile simultaneously.

**Deleting a lesson does not automatically erase its plugin files on 0.8.0.** To remove one sheet, resolve any recovered drafts, clear the editor and wait for saving to finish before deleting the lesson. Uninstalling through the catalog retains plugin data. To remove *all* stock sheets and drafts permanently, close LearnHarness, first export anything you want to keep, and remove only the plugin’s `data/sheets-v1/` folder. This plugin does not import data from another profile.

An installation already using managed session storage in a compatible development build can keep using that host’s storage and cleanup rules. The plugin does not silently migrate notes between stores. If you have an earlier experimental version, export your notes as Markdown and back up your data before changing builds. Don’t downgrade across storage implementations or while there are unresolved drafts.

Edits autosave. Keep the app open until **Saving** clears. A single note or draft can hold up to 2 MiB of UTF-8 Markdown; the stock record, including up to four recovery drafts and JSON escaping, is limited to 12 MiB. If another window saved first, use **Download draft** to keep your version before you choose **Use saved version** and confirm. **Retry save** keeps the original revision check. If saving and recovery are both unavailable, download your draft before leaving. Disable, Restricted mode and forced shutdown can discard unconfirmed edits.

## Build and test

Use Node 26 and npm 11. The bundled type-only SDK was generated from [LearnHarness v0.8.0](https://github.com/amosblomqvist/learnharness/tree/0aecb368fd47d4ad679949664c581cff74f9cce2). Optional host features are detected at runtime. No LearnHarness checkout is needed to build the plugin.

```sh
npm ci
npm run typecheck
npm run package
npm test
```

The build produces `dist/`. The package step also writes the ZIP and SHA-256 checksum under `artifacts/`. For a local test install, run `npm run install:local -- "<absolute plugins directory>"` in a disposable profile.

Optional integration test: from a matching LearnHarness checkout with dependencies installed, run `node --import tsx --test /absolute/path/to/session-cheat-sheets/scripts/check-host.mjs` after packaging. It supplies test feed and release responses to the real catalog installer, uses synthetic sessions and a temporary directory, and never requests publication.

## Credits and license

Independent community project, not endorsed by LearnHarness. See [NOTICE.md](NOTICE.md) for attribution and modification history, [LEARNHARNESS-NOTICE.md](LEARNHARNESS-NOTICE.md) for the original notices, and [LICENSE](LICENSE) for AGPL-3.0-only. Bundled third-party licenses are included in `dist/assets/THIRD-PARTY-NOTICES.txt`.
