import { useSyncExternalStore } from "react"

import { Conflict, send } from "../data"
import { scenario } from "../route"

export const PHASES = [
  "Turning off revoked tokens",
  "Applying deletions",
  "Rebuilding versions",
  "Rebuilding sharing",
  "Checking files",
]

type Health = {
  /** Which step of the rebuild runs now. */
  phase: number | null
  error: string
  /** A rebuild went through to the end. */
  rebuilt: boolean
}

/** One place for what is wrong, so that the notices, the numbers and the advice agree everywhere. */
let health: Health = { phase: null, error: "", rebuilt: false }
const listeners = new Set<() => void>()
const set = (next: Partial<Health>) => {
  health = { ...health, ...next }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useHealth() {
  const now = useSyncExternalStore(subscribe, () => health)
  const has = (name: string) => {
    if (now.rebuilt && name === "damaged") return scenario("gaps")
    if (now.rebuilt && name === "behind") return false
    return scenario(name)
  }
  return { ...now, has, missing: has("damaged") ? 2 : 0 }
}

export async function rebuild() {
  if (health.phase !== null) return
  set({ error: "", rebuilt: false })
  try {
    for (let phase = 0; phase < PHASES.length; phase++) {
      set({ phase })
      await send(true)
    }
    set({ phase: null, rebuilt: true })
  } catch (failure) {
    set({
      phase: null,
      error:
        failure instanceof Conflict
          ? "This rebuild was replaced by another one. If nobody else started it, run it again."
          : "The rebuild stopped because KeepStuff can’t be reached. It is safe to start again.",
    })
  }
}
