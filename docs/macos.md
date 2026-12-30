# macOS builds

LarpCode ships the same two shapes on macOS as on Windows: a desktop app
(`LarpCode-mac-<arch>.dmg`, plus the `.zip` the in-app updater installs) and a
standalone CLI (`larpcode-darwin-<arch>`, installed by `install-cli.sh` or
updated with `larpcode upgrade`). Apple Silicon builds target `darwin-arm64`;
Intel builds target `darwin-x64-baseline` (pre-AVX2 x86_64, like the Windows
and Linux x64 builds).

macOS packages are built on a Mac: the CLI binary is ad-hoc codesigned during
the build, and `.dmg` creation plus signing/notarization require macOS tools.
Cross-building the desktop app from another OS is not supported (node-pty and
the other native packages must match the target arch).

## Build the CLI for your own Mac

```bash
bun install --frozen-lockfile
bun run script/fetch-installer-deps.ts --target=darwin-arm64   # darwin-x64 on Intel
OPENCODE_VERSION="$(cat VERSION)" LARPCODE_CLI_DISTRIBUTION=1 \
  bun run packages/cli/script/build.ts --single --skip-install --outdir=dist-cli-darwin
# Intel Macs add --baseline:
#   bun run packages/cli/script/build.ts --single --baseline --skip-install --outdir=dist-cli-darwin
./packages/cli/dist-cli-darwin/cli-darwin-arm64/bin/opencode --version
```

`--target=darwin-<arch>` stages the pinned egress helpers (Tor,
curl-impersonate, wireproxy, wgcf, usque) that distribution CLI builds bundle
beside `bin/opencode`. Install a local build with
`script/install-cli.sh --binary <path>` (to `~/.local/bin/larpcode`), or use
the one-line installer from a release, which picks the arm64 or Intel asset
for your machine (an Intel shell under Rosetta still gets the arm64 build).

## Build the desktop app

Stage the deps for your arch, build the bundled CLI, build the app bundle,
then package with electron-builder (the Windows Inno staging in
`script/stage-installer.ts` is Windows-only and not used here):

```bash
bun install --frozen-lockfile
bun run script/fetch-installer-deps.ts --target=darwin-arm64   # darwin-x64 on Intel
OPENCODE_VERSION="$(cat VERSION)" LARPCODE_DESKTOP_DISTRIBUTION=1 \
  bun run packages/cli/script/build.ts --single --skip-install # Intel: add --baseline
OPENCODE_VERSION="$(cat VERSION)" OPENCODE_CHANNEL=prod \
  bun run --cwd packages/desktop build
cd packages/desktop
bunx electron-builder --mac --arm64 --publish never --config electron-builder.config.ts
# Intel: --x64. Output: dist/larpcode-desktop-mac-<arch>.{dmg,zip}
```

The packaged `.app` bundles the CLI at `Contents/Resources/opencode-cli` and
the egress helpers under `Contents/Resources/deps`, verified against the
shared pinned manifest during packaging. On launch (packaged builds only) the
app links `~/.local/bin/larpcode` to the bundled CLI — the macOS equivalent of
the Windows installer's PATH entry — without replacing an existing standalone
install at that path.

## Signing and notarization

Without signing credentials the app is **ad-hoc signed** (`identity: "-"` in
`packages/desktop/electron-builder.config.ts`): it runs on Apple Silicon, but
Gatekeeper shows a first-launch prompt (right-click → **Open**, or
`xattr -dr com.apple.quarantine /Applications/LarpCode.app`), the same class
of warning unsigned Windows builds get from SmartScreen.

With a Developer ID certificate configured, the same config signs with
Developer ID under the hardened runtime and the release workflow notarizes:

| Env | Where | Purpose |
| --- | --- | --- |
| `CSC_LINK`, `CSC_KEY_PASSWORD` | secrets | Developer ID certificate (.p12) electron-builder imports |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | vars/secrets | Notarization credentials (`-c.mac.notarize=true`) |

`CSC_LINK` set ⇒ `identity` is left unset so electron-builder discovers the
Developer ID identity; unset ⇒ ad-hoc. The bundled CLI and egress helpers are
listed in `mac.binaries` so notarization finds no unsigned Mach-O in the
bundle.

## Release flow

`.github/workflows/release.yml` builds macOS in the `build-macos` job, one
native runner per arch (`macos-latest` for arm64, `macos-15-intel` for x64):
fetch darwin deps → bundled + standalone CLI builds (the build script
ad-hoc-signs darwin binaries on the Mac host) → `--version`/`--help` smoke →
desktop build → electron-builder `.dmg`/`.zip`. Artifacts (`macos-cli-<arch>`,
`macos-desktop-<arch>`) are folded into the release by the Windows job via
`script/release-assets.ts`, which adds:

- `larpcode-darwin-arm64` / `larpcode-darwin-x64` to `cli.json` (what
  `larpcode upgrade` and `install-cli.sh` look up by `${platform}-${arch}`),
- `LarpCode-mac-<arch>.{dmg,zip}` to the release and the `.zip` SHA-256 to
  `update.json` `platforms` (legacy top-level `url`/`sha256` stay the Windows
  installer for older builds),
- both asset sets to `SHA256SUMS`; missing artifacts fail the release when
  `LARPCODE_REQUIRE_MACOS_CLI=1` / `LARPCODE_REQUIRE_MACOS_DESKTOP=1` (set in
  the workflow, mirroring `LARPCODE_REQUIRE_LINUX_CLI`).

## Runtime notes

- **Data dirs.** Desktop and standalone CLI share
  `~/Library/Application Support/ai.larpcode.desktop/xdg/{data,config,cache,state}`
  on macOS (the Electron `appData` location + `ai.larpcode.desktop`), mirroring
  `%APPDATA%\ai.larpcode.desktop\xdg` on Windows — a standalone macOS CLI never
  touches a stock OpenCode profile.
- **Updater.** The desktop polls `update.json`, selects
  `platforms["darwin-<arch>"]`, downloads and checksum-verifies the `.zip`,
  extracts it with `ditto`, and a detached helper swaps the `.app` bundle once
  the old app quits (previous bundle kept as a backup until the copy succeeds;
  log at `<tmpdir>/larpcode-update/swap.log`), then relaunches. An app running
  from a mounted `.dmg` is told to move to `/Applications` first.
- **Egress.** Tor/WARP/curl-impersonate darwin builds are pinned in
  `packages/util/src/larpcode-egress-manifest.ts` for both arches and bundled
  in the desktop app; the standalone CLI auto-installs the same pinned builds
  into user data on first use.

## Smoke checklist

1. CLI: `--version` reports `larpcode v<VERSION>`, `--help` exits 0.
2. `install-cli.sh --binary <build>` installs; `larpcode` runs from a fresh
   terminal; `--uninstall` removes it.
3. Desktop: app launches from the `.dmg` copy in `/Applications`;
   `~/.local/bin/larpcode --version` works after launch; Settings → Network
   WARP/Tor setup smoke (bundled helpers launch and stop with the app).
4. Update: stage a newer `update.json` pointing at a test `.zip` and confirm
   the prompt installs, swaps, and relaunches the new version.
