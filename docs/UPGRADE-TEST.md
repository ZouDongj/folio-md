# Windows installed-build upgrade verification

This checklist separates a successful release build from a real in-place upgrade. Do not mark an upgrade as passed based only on a GitHub Actions packaging result.

## Test environments

Use a disposable Windows 10/11 x64 VM or a dedicated test account. Back up any existing documents and Folio settings first. Download the official **Setup** installers, not portable executables or the source archive, from [Releases](https://github.com/amber616314-byte/folio-md/releases). Verify published SHA-256 values using `Get-FileHash -Algorithm SHA256 <installer>`.

Run the same checklist starting from v1.3.5 and v1.3.7 separately, with a fresh VM snapshot or account each time.

## Checklist

- [ ] Install the old version to a custom directory. Record the installation path and Markdown/TXT association choices. Make a test Markdown file, and record its SHA-256.
- [ ] Open the test file; change the language, theme, font size and reading width. Close Folio normally, then reopen to confirm persistence.
- [ ] With a network connection, open the old installed build. Confirm the update indicator offers v1.4.0 (or the latest stable version when repeating this test later).
- [ ] Download the update in the application. Confirm progress, successful download and the restart-to-install action. On a separate run, interrupt the network briefly and verify retry/resume or a clear recoverable failure.
- [ ] Test an unsaved edit: cancel the restart when prompted, confirm the draft remains, then save or deliberately discard it before restarting.
- [ ] Confirm the update completes without repeating the installation wizard and Folio relaunches with the new version, in the same install directory.
- [ ] Verify the saved theme, language, font size, reading width, recent files and document contents. Compare the unchanged fixture's SHA-256. Old builds without session persistence are not expected to restore historical open tabs.
- [ ] Verify existing Markdown/TXT association choices and shortcuts; open a test file from Explorer and confirm it opens in Folio.
- [ ] Exercise the v1.4.0 theme import, desktop reference, folder search, command palette and PNG export. Verify the new session restore by reopening Folio again.
- [ ] Test uninstall and reinstall only in the disposable environment. Confirm user documents remain unchanged, and verify association cleanup.

Record the old/new version, Windows build, installer hashes, pass/fail for each item, and any screenshots or logs. The Windows/macOS release regression suite does not replace this checklist.

## Automated installed-build smoke test

[Windows installed upgrade smoke](../.github/workflows/windows-upgrade-smoke.yml) runs on a disposable GitHub-hosted Windows runner for both v1.3.5 and v1.3.7. It downloads the published installers, checks their pinned SHA-256 digests, installs to a custom directory, seeds test preferences in the installed renderer, performs the silent updater invocation, and verifies the version, relaunch, saved settings, registered associations and unchanged Markdown fixture.

The workflow is read-only with respect to releases. Its installer downloads may increment GitHub's public download counters. Do not execute the smoke script on a personal Windows installation.

The workflow result is separate from the interactive checklist above: updater discovery, network interruption, unsaved-edit prompts, deliberate association opt-out choices and native desktop interactions still need interactive verification.
