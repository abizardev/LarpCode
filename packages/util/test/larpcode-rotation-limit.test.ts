import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { larpcodeDataDir } from "../src/larpcode-egress-state.js"
import {
  reserveRotation,
  resetRotationLimit,
  rotationTimestamps,
} from "../src/larpcode-rotation-limit.js"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "larpcode-rotation-limit-test-"))
const previousXdg = process.env.XDG_DATA_HOME
process.env.XDG_DATA_HOME = root

afterAll(() => {
  if (previousXdg === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = previousXdg
  fs.rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  resetRotationLimit()
})

afterEach(() => {
  resetRotationLimit()
  fs.rmSync(`${limitFile()}.lock`, { force: true })
})

function limitFile(): string {
  return path.join(larpcodeDataDir(), "egress", "rotations.json")
}

function writeLock(content: string) {
  fs.mkdirSync(path.dirname(limitFile()), { recursive: true })
  fs.writeFileSync(`${limitFile()}.lock`, content, "utf8")
}

describe("shared rotation cap", () => {
  test("allows exactly the configured number of rotations per rolling hour", async () => {
    const now = 1_700_000_000_000
    for (let used = 1; used <= 3; used += 1) {
      expect(await reserveRotation(3, now + used)).toEqual({ ok: true, used, limit: 3 })
    }
    const denied = await reserveRotation(3, now + 10)
    expect(denied).toEqual({
      ok: false,
      used: 3,
      limit: 3,
      retryAfterMs: now + 1 + 3_600_000 - (now + 10),
    })
    expect(rotationTimestamps(now + 10)).toEqual([now + 1, now + 2, now + 3])
  })

  test("persists reservations to disk and shares them across callers", async () => {
    const now = 1_700_100_000_000
    const first = await reserveRotation(30, now)
    expect(first).toEqual({ ok: true, used: 1, limit: 30 })
    expect(fs.existsSync(limitFile())).toBe(true)
    const stored = JSON.parse(fs.readFileSync(limitFile(), "utf8")) as { timestamps: number[] }
    expect(stored.timestamps).toEqual([now])

    const second = await reserveRotation(30, now + 1)
    expect(second).toEqual({ ok: true, used: 2, limit: 30 })
    expect(rotationTimestamps(now + 1)).toEqual([now, now + 1])
  })

  test("drops timestamps older than one hour and recovers capacity", async () => {
    const now = 1_700_200_000_000
    expect(await reserveRotation(1, now)).toMatchObject({ ok: true, used: 1 })
    expect(await reserveRotation(1, now + 3_599_999)).toMatchObject({
      ok: false,
      used: 1,
      retryAfterMs: 1,
    })
    expect(await reserveRotation(1, now + 3_600_000)).toEqual({ ok: true, used: 1, limit: 1 })
    expect(rotationTimestamps(now + 3_600_000)).toEqual([now + 3_600_000])
  })

  test("supports legacy array logs, ignores invalid entries, and floors the limit at one", async () => {
    fs.mkdirSync(path.dirname(limitFile()), { recursive: true })
    const now = 1_700_300_000_000
    fs.writeFileSync(limitFile(), JSON.stringify([now - 100, "bad", null, now - 3_700_000]), "utf8")
    expect(rotationTimestamps(now)).toEqual([now - 100])
    expect(await reserveRotation(0, now)).toEqual({ ok: false, used: 1, limit: 1, retryAfterMs: 3_600_000 - 100 })
  })

  test("recovers a lock abandoned by a dead owner instead of refusing forever", async () => {
    writeLock(JSON.stringify({ pid: 999_999_999, token: "dead", at: Date.now() - 1_000 }))
    expect(await reserveRotation(2, 1_700_500_000_000)).toEqual({ ok: true, used: 1, limit: 2 })
    // Our own lock is released after the reservation, not left behind.
    expect(fs.existsSync(`${limitFile()}.lock`)).toBe(false)
  })

  test("recovers a legacy pid-only lock whose owner is gone", async () => {
    writeLock("999999999")
    expect(await reserveRotation(2, 1_700_600_000_000)).toEqual({ ok: true, used: 1, limit: 2 })
  })

  test("recovers a lock that has sat far longer than any reservation takes", async () => {
    // Even a live pid: nobody holds this lock for two minutes of wall time.
    writeLock(JSON.stringify({ pid: process.pid, token: "stale", at: Date.now() - 120_000 }))
    expect(await reserveRotation(2, 1_700_700_000_000)).toEqual({ ok: true, used: 1, limit: 2 })
  })

  test("malformed logs fall back to empty and reset removes the file", async () => {
    fs.mkdirSync(path.dirname(limitFile()), { recursive: true })
    fs.writeFileSync(limitFile(), "{not json", "utf8")
    expect(rotationTimestamps(1_700_400_000_000)).toEqual([])
    expect(await reserveRotation(2, 1_700_400_000_000)).toEqual({ ok: true, used: 1, limit: 2 })
    resetRotationLimit()
    expect(fs.existsSync(limitFile())).toBe(false)
  })
})
