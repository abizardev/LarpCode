#!/usr/bin/env bun
// Assembles and verifies the files attached to a GitHub release.
//
// Inputs (produced earlier in the release jobs):
//   installer/dist/LarpCode-Setup.exe
//   packages/cli/dist-cli/cli-windows-x64-baseline/bin/opencode.exe
//   packages/cli/dist-cli-linux/cli-linux-x64-baseline/bin/opencode
//   packages/cli/dist-cli-linux/cli-linux-arm64/bin/opencode
//     (built by the Linux CLI jobs; required when
//     LARPCODE_REQUIRE_LINUX_CLI=1, as in the release workflow)
//   packages/cli/dist-cli-darwin/cli-darwin-arm64/bin/opencode
//   packages/cli/dist-cli-darwin/cli-darwin-x64-baseline/bin/opencode
//     (built by the macOS jobs; required when
//     LARPCODE_REQUIRE_MACOS_CLI=1, as in the release workflow)
//   dist-mac-desktop/darwin-<arch>/larpcode-desktop-mac-<arch>.{dmg,zip}
//     (built by the macOS desktop jobs; required when
//     LARPCODE_REQUIRE_MACOS_DESKTOP=1)
//   script/install-cli.ps1
//   script/install-cli.sh
//
// Output: dist/release/
//   LarpCode-Setup.exe
//   larpcode.exe
//   larpcode-linux-x64, larpcode-linux-arm64 (when the Linux CLIs were built)
//   larpcode-darwin-arm64, larpcode-darwin-x64 (when the macOS CLIs were built)
//   LarpCode-mac-arm64.{dmg,zip}, LarpCode-mac-x64.{dmg,zip} (macOS desktop app)
//   install-cli.ps1
//   install-cli.sh
//   LarpCode-<version>-source.zip
//   update.json
//   cli.json
//   SHA256SUMS
//
// The script fails if the CLI does not report the expected version, if an
// input is missing or implausibly small, or if a generated manifest is invalid.
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { copyFile, mkdir, readFile, readdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"

const root = path.resolve(import.meta.dir, "..")
process.chdir(root)

const version = (await readFile("VERSION", "utf8")).trim()
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`VERSION must be semver-like, got ${version}`)

const tag = process.env.LARPCODE_TAG || `v${version}`
if (tag !== `v${version}`) throw new Error(`LARPCODE_TAG ${tag} does not match VERSION v${version}`)

const repository = process.env.GITHUB_REPOSITORY || "Tazmyan/LarpCode"
const updateUrl =
  process.env.LARPCODE_UPDATE_URL || `https://github.com/${repository}/releases/latest/download/LarpCode-Setup.exe`
if (!updateUrl.startsWith("https://")) throw new Error(`LARPCODE_UPDATE_URL must be https, got ${updateUrl}`)

const installer = "installer/dist/LarpCode-Setup.exe"
const cli = "packages/cli/dist-cli/cli-windows-x64-baseline/bin/opencode.exe"
// Keyed by `${process.platform}-${process.arch}`, which is what the
// standalone updater and install-cli.sh look up, so `larpcode upgrade`
// works on Linux (including Arch and Arch Linux ARM) and macOS with no
// client change.
const platformClis = [
  {
    key: "linux-x64",
    source: "packages/cli/dist-cli-linux/cli-linux-x64-baseline/bin/opencode",
    name: "larpcode-linux-x64",
    requireEnv: "LARPCODE_REQUIRE_LINUX_CLI",
  },
  {
    key: "linux-arm64",
    source: "packages/cli/dist-cli-linux/cli-linux-arm64/bin/opencode",
    name: "larpcode-linux-arm64",
    requireEnv: "LARPCODE_REQUIRE_LINUX_CLI",
  },
  {
    key: "darwin-arm64",
    source: "packages/cli/dist-cli-darwin/cli-darwin-arm64/bin/opencode",
    name: "larpcode-darwin-arm64",
    requireEnv: "LARPCODE_REQUIRE_MACOS_CLI",
  },
  {
    key: "darwin-x64",
    source: "packages/cli/dist-cli-darwin/cli-darwin-x64-baseline/bin/opencode",
    name: "larpcode-darwin-x64",
    requireEnv: "LARPCODE_REQUIRE_MACOS_CLI",
  },
] as const

// electron-builder names its macOS artifacts larpcode-desktop-mac-<arch>;
// the .zip is the desktop updater's payload, the .dmg is the download.
const macDesktops = [
  {
    key: "darwin-arm64",
    source: "dist-mac-desktop/darwin-arm64/larpcode-desktop-mac-arm64",
    name: "LarpCode-mac-arm64",
  },
  {
    key: "darwin-x64",
    source: "dist-mac-desktop/darwin-x64/larpcode-desktop-mac-x64",
    name: "LarpCode-mac-x64",
  },
] as const
const installScript = "script/install-cli.ps1"
const linuxInstallScript = "script/install-cli.sh"
const release = path.join(root, "dist", "release")
const installerName = "LarpCode-Setup.exe"
const cliName = "larpcode.exe"
const sourceName = `LarpCode-${version}-source.zip`

async function exists(target: string) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function require(file: string, label: string, minimum: number) {
  if (!(await exists(file))) throw new Error(`${label} is missing: ${file}`)
  const size = (await stat(file)).size
  if (size < minimum) throw new Error(`${label} is suspiciously small: ${file} (${size} bytes)`)
}

function sha256(file: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256")
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")))
  })
}

await require(installer, "installer", 50 * 1024 * 1024)
await require(cli, "standalone CLI", 20 * 1024 * 1024)
await require(installScript, "CLI install script", 1024)
await require(linuxInstallScript, "Linux CLI install script", 1024)
const desktopManifest = (await Bun.file("installer/app/desktop-pkg/package.json").json()) as { version?: string }
if (desktopManifest.version !== version) {
  throw new Error(`desktop package version ${JSON.stringify(desktopManifest.version)} does not match VERSION ${version}`)
}
// The Linux and macOS binaries cannot be probed from the Windows job; their
// own jobs run `--version` on them before uploading. Here we only check they
// exist and are plausibly compiled CLIs, then publish them under stable
// asset names.
const includedPlatformClis: (typeof platformClis)[number][] = []
for (const cli of platformClis) {
  if (await exists(cli.source)) {
    await require(cli.source, `${cli.key} standalone CLI`, 20 * 1024 * 1024)
    includedPlatformClis.push(cli)
  } else if (process.env[cli.requireEnv] === "1")
    throw new Error(`${cli.key} standalone CLI is missing: ${cli.source} (${cli.requireEnv}=1)`)
  else console.warn(`warning: ${cli.source} not found; release will not include ${cli.name}`)
}

const includedMacDesktops: (typeof macDesktops)[number][] = []
for (const desktop of macDesktops) {
  const dmg = `${desktop.source}.dmg`
  const zip = `${desktop.source}.zip`
  if ((await exists(dmg)) && (await exists(zip))) {
    await require(dmg, `macOS desktop (${desktop.key}.dmg)`, 50 * 1024 * 1024)
    await require(zip, `macOS desktop (${desktop.key}.zip)`, 50 * 1024 * 1024)
    includedMacDesktops.push(desktop)
  } else if (process.env.LARPCODE_REQUIRE_MACOS_DESKTOP === "1")
    throw new Error(`macOS desktop (${desktop.key}) is missing: ${dmg} / ${zip} (LARPCODE_REQUIRE_MACOS_DESKTOP=1)`)
  else console.warn(`warning: macOS desktop (${desktop.key}) not found; release will not include ${desktop.name}`)
}

if (process.platform !== "win32") throw new Error("release-assets.ts runs on Windows")
const probe = Bun.spawnSync([path.resolve(cli), "--version"])
if (probe.exitCode !== 0) {
  throw new Error(`larpcode.exe --version failed: ${probe.stderr.toString().trim() || `exit ${probe.exitCode}`}`)
}
const reported = probe.stdout.toString().trim()
if (reported !== `larpcode v${version}`) {
  throw new Error(`larpcode.exe --version reported ${JSON.stringify(reported)}, expected "larpcode v${version}"`)
}

await rm(release, { recursive: true, force: true })
await mkdir(release, { recursive: true })

await copyFile(installer, path.join(release, installerName))
await copyFile(cli, path.join(release, cliName))
for (const platformCli of includedPlatformClis)
  await copyFile(platformCli.source, path.join(release, platformCli.name))
for (const desktop of includedMacDesktops) {
  await copyFile(`${desktop.source}.dmg`, path.join(release, `${desktop.name}.dmg`))
  await copyFile(`${desktop.source}.zip`, path.join(release, `${desktop.name}.zip`))
}
await copyFile(installScript, path.join(release, "install-cli.ps1"))
// Normalize to LF: this script runs on the Windows release job, where a
// checkout can hand us a CRLF install-cli.sh, and a CRLF shell script fails
// on Linux with `set: invalid option: -` / `$'\r': command not found`.
await Bun.write(
  path.join(release, "install-cli.sh"),
  (await readFile(linuxInstallScript, "utf8")).replaceAll("\r\n", "\n"),
)
await $`git archive --format=zip --prefix=LarpCode-${version}/ -o ${path.join(release, sourceName)} HEAD`

const installerSha = await sha256(path.join(release, installerName))
const cliSha = await sha256(path.join(release, cliName))
const platformCliShas = new Map<string, string>()
for (const platformCli of includedPlatformClis)
  platformCliShas.set(platformCli.key, await sha256(path.join(release, platformCli.name)))
const macDesktopShas = new Map<string, string>()
for (const desktop of includedMacDesktops)
  macDesktopShas.set(desktop.key, await sha256(path.join(release, `${desktop.name}.zip`)))

// `url`/`sha256` stay the Windows installer for older desktop builds; newer
// builds select their own asset from `platforms` (see update-feed.ts).
await Bun.write(
  path.join(release, "update.json"),
  JSON.stringify(
    {
      version,
      url: updateUrl,
      sha256: installerSha,
      platforms: {
        "win32-x64": { url: updateUrl, sha256: installerSha },
        ...Object.fromEntries(
          includedMacDesktops.map((desktop) => [
            desktop.key,
            {
              url: `https://github.com/${repository}/releases/download/${tag}/${desktop.name}.zip`,
              sha256: macDesktopShas.get(desktop.key)!,
            },
          ]),
        ),
      },
      notes: "",
    },
    null,
    2,
  ) + "\n",
)
await Bun.write(
  path.join(release, "cli.json"),
  JSON.stringify(
    {
      version,
      assets: {
        "win32-x64": {
          url: `https://github.com/${repository}/releases/download/${tag}/${cliName}`,
          sha256: cliSha,
        },
        ...Object.fromEntries(
          includedPlatformClis.map((platformCli) => [
            platformCli.key,
            {
              url: `https://github.com/${repository}/releases/download/${tag}/${platformCli.name}`,
              sha256: platformCliShas.get(platformCli.key)!,
            },
          ]),
        ),
      },
    },
    null,
    2,
  ) + "\n",
)

const names = (await readdir(release, { withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name !== "SHA256SUMS")
  .map((entry) => entry.name)
  .sort()
const sums = await Promise.all(names.map(async (name) => `${await sha256(path.join(release, name))}  ${name}`))
await Bun.write(path.join(release, "SHA256SUMS"), sums.join("\n") + "\n")

// Read the manifests back so a typo cannot ship a feed the CLIs reject.
const update = (await Bun.file(path.join(release, "update.json")).json()) as {
  version?: string
  url?: string
  sha256?: string
  platforms?: Record<string, { url?: string; sha256?: string }>
}
if (update.version !== version) throw new Error("update.json has the wrong version")
if (update.url !== updateUrl) throw new Error("update.json has the wrong url")
if (update.sha256 !== installerSha) throw new Error("update.json has the wrong installer sha256")
for (const desktop of includedMacDesktops) {
  const entry = update.platforms?.[desktop.key]
  if (entry?.sha256 !== macDesktopShas.get(desktop.key))
    throw new Error(`update.json has the wrong ${desktop.key} desktop sha256`)
  if (!entry.url?.endsWith(`/${tag}/${desktop.name}.zip`))
    throw new Error(`update.json has the wrong ${desktop.key} desktop url`)
}

const manifest = (await Bun.file(path.join(release, "cli.json")).json()) as {
  version?: string
  assets?: Record<string, { url?: string; sha256?: string }>
}
if (manifest.version !== version) throw new Error("cli.json has the wrong version")
if (manifest.assets?.["win32-x64"]?.sha256 !== cliSha) throw new Error("cli.json has the wrong CLI sha256")
if (!manifest.assets?.["win32-x64"]?.url?.endsWith(`/${tag}/${cliName}`)) {
  throw new Error("cli.json has the wrong CLI url")
}
for (const platformCli of includedPlatformClis) {
  if (manifest.assets?.[platformCli.key]?.sha256 !== platformCliShas.get(platformCli.key))
    throw new Error(`cli.json has the wrong ${platformCli.key} CLI sha256`)
  if (!manifest.assets?.[platformCli.key]?.url?.endsWith(`/${tag}/${platformCli.name}`)) {
    throw new Error(`cli.json has the wrong ${platformCli.key} CLI url`)
  }
}

const shippedInstallScript = await readFile(path.join(release, "install-cli.sh"), "utf8")
if (shippedInstallScript.includes("\r")) throw new Error("install-cli.sh must ship with LF line endings")

console.log(`release assets for LarpCode ${version} (${tag}):`)
for (const line of sums) {
  const [hash, name] = line.split("  ")
  const size = (await stat(path.join(release, name!))).size
  console.log(`  ${name}  ${(size / 1024 / 1024).toFixed(1)} MB  ${hash!.slice(0, 12)}…`)
}
