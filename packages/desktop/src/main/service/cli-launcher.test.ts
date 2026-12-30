import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ensureCliLauncher, launcherPath, planLauncher, type LauncherState } from "./cli-launcher"

const bundled = "/Applications/LarpCode.app/Contents/Resources/opencode-cli"
const moved = "/Volumes/Archive/LarpCode.app/Contents/Resources/opencode-cli"

describe("CLI launcher plan", () => {
  test.each([
    { name: "missing link is created", state: { kind: "missing" }, plan: "create" },
    { name: "link already at the bundled CLI is kept", state: { kind: "symlink", target: bundled }, plan: "keep" },
    { name: "link to a moved app bundle is re-pointed", state: { kind: "symlink", target: moved }, plan: "replace" },
    { name: "standalone CLI file is never replaced", state: { kind: "file" }, plan: "keep" },
    {
      name: "link to another binary is kept",
      state: { kind: "symlink", target: "/opt/homebrew/bin/something" },
      plan: "keep",
    },
    { name: "directory at the link path is kept", state: { kind: "other" }, plan: "keep" },
  ] satisfies Array<{ name: string; state: LauncherState; plan: string }>)("$name", ({ state, plan }) => {
    expect(planLauncher(state, bundled)).toBe(plan)
  })

  test.skipIf(process.platform === "win32")("ensure creates the link and keeps a standalone file", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "larpcode-launcher-test-"))
    const cli = path.join(home, "LarpCode.app", "Contents", "Resources", "opencode-cli")
    mkdirSync(path.dirname(cli), { recursive: true })
    writeFileSync(cli, "#!/bin/sh\n")

    expect(ensureCliLauncher({ home, bundledCli: cli, platform: "darwin" })).toEqual({
      link: launcherPath(home),
      plan: "create",
    })
    expect(readlinkSync(launcherPath(home))).toBe(cli)
    expect(ensureCliLauncher({ home, bundledCli: cli, platform: "darwin" })?.plan).toBe("keep")

    // A standalone file at the same path wins over the desktop link.
    const fileHome = mkdtempSync(path.join(os.tmpdir(), "larpcode-launcher-file-"))
    const fileLink = launcherPath(fileHome)
    mkdirSync(path.dirname(fileLink), { recursive: true })
    writeFileSync(fileLink, "standalone")
    expect(ensureCliLauncher({ home: fileHome, bundledCli: cli, platform: "darwin" })?.plan).toBe("keep")
    expect(readFileSync(fileLink, "utf8")).toBe("standalone")

    // Non-macOS platforms never touch the home directory.
    expect(ensureCliLauncher({ home, bundledCli: cli, platform: "linux" })).toBeUndefined()
  })
})
