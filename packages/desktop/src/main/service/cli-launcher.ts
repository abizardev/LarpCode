// macOS equivalent of the Windows installer's PATH entry: typing `larpcode`
// runs the CLI bundled inside the app. The desktop app links
// ~/.local/bin/larpcode to Contents/Resources/opencode-cli on launch (and
// from the Install CLI menu); the standalone CLI's own XDG isolation on
// macOS (packages/util/src/global-roots.ts) gives the linked binary the same
// LarpCode-owned roots the Windows larpcode.cmd sets by hand. An existing
// standalone install at that path is never replaced.

import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs"
import path from "node:path"

export type LauncherPlan = "create" | "replace" | "keep"

export type LauncherState =
  | { readonly kind: "missing" }
  | { readonly kind: "file" }
  | { readonly kind: "symlink"; readonly target: string }
  | { readonly kind: "other" }

export function launcherPath(home: string): string {
  return path.join(home, ".local", "bin", "larpcode")
}

// A symlink this app (or an earlier move of it) created: the bundled CLI
// inside some .app bundle, wherever the bundle currently lives.
export function isBundledCliTarget(target: string): boolean {
  return target.split(path.sep).join("/").endsWith("/Contents/Resources/opencode-cli")
}

export function planLauncher(state: LauncherState, bundledCli: string): LauncherPlan {
  if (state.kind === "missing") return "create"
  if (state.kind === "symlink" && isBundledCliTarget(state.target)) {
    return state.target === bundledCli ? "keep" : "replace"
  }
  return "keep"
}

function inspect(link: string): LauncherState {
  try {
    const stat = lstatSync(link)
    if (stat.isSymbolicLink()) return { kind: "symlink", target: readlinkSync(link) }
    return stat.isFile() ? { kind: "file" } : { kind: "other" }
  } catch {
    return { kind: "missing" }
  }
}

export function ensureCliLauncher(input: {
  readonly home: string
  readonly bundledCli: string
  readonly platform?: string
}): { readonly link: string; readonly plan: LauncherPlan } | undefined {
  if ((input.platform ?? process.platform) !== "darwin") return undefined
  if (!existsSync(input.bundledCli)) return undefined

  const link = launcherPath(input.home)
  const plan = planLauncher(inspect(link), input.bundledCli)
  if (plan === "keep") return { link, plan }

  if (plan === "replace") unlinkSync(link)
  mkdirSync(path.dirname(link), { recursive: true })
  symlinkSync(input.bundledCli, link)
  return { link, plan }
}
