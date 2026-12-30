import { describe, expect, test } from "bun:test"
import { parseUpdateFeed, selectUpdateAsset } from "./update-feed"

const sha = "a".repeat(64)
const win = { url: "https://github.com/Tazmyan/LarpCode/releases/download/v1.2.0/LarpCode-Setup.exe", sha256: sha }
const macArm = {
  url: "https://github.com/Tazmyan/LarpCode/releases/download/v1.2.0/LarpCode-mac-arm64.zip",
  sha256: "b".repeat(64),
}
const macX64 = {
  url: "https://github.com/Tazmyan/LarpCode/releases/download/v1.2.0/LarpCode-mac-x64.zip",
  sha256: "c".repeat(64),
}

describe("update feed", () => {
  test.each([
    {
      name: "legacy feed selects the Windows installer on win32-x64",
      body: { version: "1.2.0", ...win },
      platform: "win32",
      arch: "x64",
      expected: win,
    },
    {
      name: "legacy feed offers nothing on darwin-arm64",
      body: { version: "1.2.0", ...win },
      platform: "darwin",
      arch: "arm64",
      expected: undefined,
    },
    {
      name: "platforms feed selects the matching macOS zip",
      body: { version: "1.2.0", url: win.url, sha256: win.sha256, platforms: { "darwin-arm64": macArm, "darwin-x64": macX64 } },
      platform: "darwin",
      arch: "arm64",
      expected: macArm,
    },
    {
      name: "platforms feed selects the Intel macOS zip",
      body: { version: "1.2.0", platforms: { "darwin-arm64": macArm, "darwin-x64": macX64 } },
      platform: "darwin",
      arch: "x64",
      expected: macX64,
    },
    {
      name: "explicit win32-x64 platform entry beats the legacy pair",
      body: {
        version: "1.2.0",
        url: win.url,
        sha256: win.sha256,
        platforms: { "win32-x64": { url: "https://example.com/other.exe", sha256: "d".repeat(64) } },
      },
      platform: "win32",
      arch: "x64",
      expected: { url: "https://example.com/other.exe", sha256: "d".repeat(64) },
    },
    {
      name: "http URLs are rejected",
      body: { version: "1.2.0", platforms: { "darwin-arm64": { url: "http://example.com/x.zip", sha256: sha } } },
      platform: "darwin",
      arch: "arm64",
      expected: undefined,
    },
    {
      name: "malformed checksums are rejected",
      body: { version: "1.2.0", platforms: { "darwin-arm64": { url: macArm.url, sha256: "xyz" } } },
      platform: "darwin",
      arch: "arm64",
      expected: undefined,
    },
  ])("$name", ({ body, platform, arch, expected }) => {
    const feed = parseUpdateFeed(body)
    expect(feed?.version).toBe("1.2.0")
    expect(feed && selectUpdateAsset(feed, platform, arch)).toEqual(expected)
  })

  test.each([
    { name: "missing version", body: { url: win.url, sha256: win.sha256 } },
    { name: "blank version", body: { version: "  ", url: win.url, sha256: win.sha256 } },
    { name: "non-object body", body: "1.2.0" },
    { name: "null body", body: null },
  ])("rejects a feed with $name", ({ body }) => {
    expect(parseUpdateFeed(body)).toBeUndefined()
  })
})
