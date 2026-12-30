// Pure parsing/selection for the public LarpCode release feed (update.json).
//
// The feed is unauthenticated, so every entry is validated before use: only
// https URLs and 64-hex SHA-256 values are accepted. New feeds carry a
// per-platform `platforms` map keyed by `${platform}-${arch}`; older feeds
// have a single top-level url/sha256 pair that describes the Windows
// installer and keeps working as the legacy `win32-x64` entry.

export type UpdateAsset = {
  readonly url: string
  readonly sha256: string
}

export type UpdateFeed = {
  readonly version: string
  readonly assets: ReadonlyMap<string, UpdateAsset>
}

const SHA256 = /^[0-9a-f]{64}$/i

function asset(value: unknown): UpdateAsset | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.url !== "string" || !/^https:\/\//.test(record.url)) return undefined
  if (typeof record.sha256 !== "string" || !SHA256.test(record.sha256)) return undefined
  return { url: record.url, sha256: record.sha256.toLowerCase() }
}

export function parseUpdateFeed(body: unknown): UpdateFeed | undefined {
  if (typeof body !== "object" || body === null) return undefined
  const record = body as Record<string, unknown>
  if (typeof record.version !== "string" || !record.version.trim()) return undefined

  const assets = new Map<string, UpdateAsset>()
  if (typeof record.platforms === "object" && record.platforms !== null) {
    for (const [key, value] of Object.entries(record.platforms as Record<string, unknown>)) {
      const parsed = asset(value)
      if (parsed) assets.set(key, parsed)
    }
  }

  // Legacy single-installer feed: an explicit win32-x64 platform entry wins.
  const legacy = asset(record)
  if (legacy && !assets.has("win32-x64")) assets.set("win32-x64", legacy)

  return { version: record.version, assets }
}

export function selectUpdateAsset(
  feed: UpdateFeed,
  platform: string = process.platform,
  arch: string = process.arch,
): UpdateAsset | undefined {
  return feed.assets.get(`${platform}-${arch}`)
}
