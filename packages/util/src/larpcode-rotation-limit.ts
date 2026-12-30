// Shared LarpCode egress rotation cap. The rolling hour cap persists in the
// user data directory and is locked so a restart or second server instance
// cannot reset it.

import { randomUUID } from "node:crypto"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { larpcodeDataDir, sleep } from "./larpcode-egress-state.js"

export type RotationReservation =
  | { readonly ok: true; readonly used: number; readonly limit: number }
  | { readonly ok: false; readonly used: number; readonly limit: number; readonly retryAfterMs: number }

function limitFile(): string {
  return join(larpcodeDataDir(), "egress", "rotations.json")
}

function lockFile(): string {
  return `${limitFile()}.lock`
}

// A reserved rotation's critical section is synchronous and short, so a lock
// whose owner is dead or that has simply been sitting there far longer than
// any reservation takes is abandoned (e.g. the holder crashed). Without this
// recovery one crash would refuse every later reservation forever.
const LOCK_STALE_MS = 90_000

type LockInfo = { readonly pid: number; readonly token: string; readonly at: number }

function readLock(file: string): LockInfo | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof raw === "object" && raw !== null) {
      const record = raw as Partial<LockInfo>
      if (typeof record.pid === "number" && typeof record.token === "string" && typeof record.at === "number") {
        return { pid: record.pid, token: record.token, at: record.at }
      }
      return undefined
    }
    // Legacy format written by older builds: the bare pid.
    const pid = Number(raw)
    return Number.isInteger(pid) && pid > 0 ? { pid, token: "", at: 0 } : undefined
  } catch {
    return undefined
  }
}

function lockAgeMs(file: string, info: LockInfo | undefined, now: number): number {
  if (info && info.at > 0) return now - info.at
  try {
    return now - statSync(file).mtimeMs
  } catch {
    return 0
  }
}

function lockStale(file: string, now: number): boolean {
  const info = readLock(file)
  if (!info) {
    // Unreadable or mid-write lock: only stale once the file itself is old,
    // so a creator between open("wx") and write is never stolen from.
    return lockAgeMs(file, undefined, now) > LOCK_STALE_MS
  }
  if (info.pid !== process.pid) {
    try {
      process.kill(info.pid, 0)
    } catch (error) {
      // EPERM means the owner exists but belongs to another user: alive.
      if ((error as NodeJS.ErrnoException).code !== "EPERM") return true
    }
  }
  return lockAgeMs(file, info, now) > LOCK_STALE_MS
}

async function acquireLock(timeoutMs = 5_000): Promise<(() => void) | undefined> {
  const file = lockFile()
  mkdirSync(dirname(file), { recursive: true })
  const token = randomUUID()
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      const fd = openSync(file, "wx")
      writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }))
      closeSync(fd)
      return () => {
        try {
          // Only release our own lock: a stale-steal may have replaced it.
          if (readLock(file)?.token === token) rmSync(file, { force: true })
        } catch {
          /* ignore */
        }
      }
    } catch {
      if (lockStale(file, Date.now())) {
        try {
          rmSync(file, { force: true })
        } catch {
          /* ignore */
        }
        continue
      }
      if (Date.now() >= deadline) return undefined
      await sleep(50)
    }
  }
}

function readTimestamps(now: number): number[] {
  try {
    const raw = JSON.parse(readFileSync(limitFile(), "utf8")) as unknown
    const list = Array.isArray(raw) ? raw : ((raw as { timestamps?: unknown } | null)?.timestamps ?? [])
    if (!Array.isArray(list)) return []
    const cutoff = now - 3_600_000
    return list.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > cutoff)
  } catch {
    return []
  }
}

export async function reserveRotation(limit: number, now = Date.now()): Promise<RotationReservation> {
  const max = Math.max(1, Math.floor(limit))
  const release = await acquireLock()
  if (!release) return { ok: false, used: 0, limit: max, retryAfterMs: 5_000 }
  try {
    const timestamps = readTimestamps(now)
    if (timestamps.length >= max) {
      const oldest = Math.min(...timestamps)
      return { ok: false, used: timestamps.length, limit: max, retryAfterMs: Math.max(0, oldest + 3_600_000 - now) }
    }
    timestamps.push(now)
    mkdirSync(dirname(limitFile()), { recursive: true })
    writeFileSync(limitFile(), JSON.stringify({ timestamps }, null, 2), "utf8")
    return { ok: true, used: timestamps.length, limit: max }
  } finally {
    release()
  }
}

export function rotationTimestamps(now = Date.now()): number[] {
  return readTimestamps(now)
}

export function resetRotationLimit(): void {
  try {
    if (existsSync(limitFile())) rmSync(limitFile(), { force: true })
  } catch {
    /* ignore */
  }
}
