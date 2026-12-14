# Credits and license

Session Cheat Sheets is an independent community plugin for [LearnHarness](https://github.com/amosblomqvist/learnharness). LearnHarness was created by Amos Blomqvist and its contributors. This plugin is not affiliated with or endorsed by the project.

The original Cheat Sheets feature was designed and implemented by [JoaoLuz-pixel](https://github.com/JoaoLuz-pixel) in LearnHarness fork v0.7.4, commit [e7ff76282e219808aa77452dd1433668a41cd618](https://github.com/JoaoLuz-pixel/learnharness/commit/e7ff76282e219808aa77452dd1433668a41cd618), and described in [Discussion #965](https://github.com/amosblomqvist/learnharness/discussions/965#discussioncomment-20387674). [LukasMRiedl’s fork](https://github.com/LukasMRiedl/learnharness) carried the feature forward. LEARNHARNESS-NOTICE.md (LEARNHARNESS-NOTICE.txt in the built package) preserves the historical credits and notices for these derivatives.

**Modification, 2026-12-13:** Lukas Riedl adapted the session sheet, shared Markdown separator and export formatters into a plugin with its own frontend, backend, and recovery logic.

**Modification, 2026-12-14:** Lukas Riedl added search, editor position tracking, offline PDF output and a portable LearnHarness 0.8.0 implementation using the host’s session surface and plugin data directory. On supporting builds, a side panel, selection actions, and existing managed session storage are detected at runtime. The type-only SDK is generated from LearnHarness v0.8.0 (0aecb368fd47d4ad679949664c581cff74f9cce2).

**Modification, 2026-12-14 (v0.4.1 preview):** The standalone store and stock UI are no longer active. The plugin requires the three development Plugin API changes to add a selected passage as Markdown, save it in native session data, and collect a settled tutor answer via a native action. The SDK was generated from the exact combined public host source described in HOST.md.

Prior copyright and attribution remain with their holders. The plugin and derivative code are licensed under the GNU Affero General Public License, version 3 only (AGPL-3.0-only); see LICENSE (LICENSE.txt in the built package). The complete corresponding source and build instructions for this release are at https://github.com/LukasMRiedl/learnharness-cheat-sheets/tree/v0.4.1. Bundled third-party libraries retain their own licenses, inventoried under dist/assets/THIRD-PARTY-NOTICES.txt.
