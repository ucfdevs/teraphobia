// The preset profile avatars (FR-15). The list lives in shared/schemas, so the server, web and iOS apps share it.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Same depth from src/lib and dist/lib, so this works under tsx and after tsc.
const COMMON_SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'shared', 'schemas', 'common.schema.json')

export const AVATAR_IDS: readonly string[] = JSON.parse(readFileSync(COMMON_SCHEMA, 'utf8')).definitions.AvatarId.enum

// Before #114 the iOS app saved its own ids. Old accounts, and old builds still sending them, get the matching preset.
const OLD_IOS_IDS: Record<string, string> = {
  villager: 'villager-lantern',
  vampire: 'monster-vampire',
  witch: 'monster-witch',
  werewolf: 'monster-werewolf',
}

// The preset for a saved or sent id, or null when it isn't one.
export function presetAvatar(id: unknown): string | null {
  if (typeof id !== 'string') return null
  const trimmed = id.trim()
  const preset = OLD_IOS_IDS[trimmed] ?? trimmed
  return AVATAR_IDS.includes(preset) ? preset : null
}
