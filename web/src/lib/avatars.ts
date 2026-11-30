import type { PublicSeat } from '../../../shared/generated/SocketEvents';

export type AvatarId = NonNullable<PublicSeat['avatarId']>;
export interface PresetAvatar {
    id: AvatarId;
    label: string;
    role: 'Villager' | 'Monster';
    badge: string;
}

export const PRESET_AVATARS: readonly PresetAvatar[] = [
    { id: 'villager-lantern', label: 'Lantern Keeper', role: 'Villager', badge: '🕯️' },
    { id: 'villager-scholar', label: 'Town Scholar', role: 'Villager', badge: '📜' },
    { id: 'villager-watchman', label: 'Night Watchman', role: 'Villager', badge: '🦉' },
    { id: 'villager-herbalist', label: 'Herbalist', role: 'Villager', badge: '🌿' },
    { id: 'monster-vampire', label: 'Vampire', role: 'Monster', badge: '🧛' },
    { id: 'monster-witch', label: 'Witch', role: 'Monster', badge: '🧙' },
    { id: 'monster-werewolf', label: 'Werewolf', role: 'Monster', badge: '🐺' },
] as const;

const AVATAR_MAP = new Map<AvatarId, PresetAvatar>(
    PRESET_AVATARS.map((avatar) => [avatar.id, avatar]),
);

export function getAvatarById(avatarId: AvatarId | null | undefined): PresetAvatar | null {
    if (!avatarId) return null;
    return AVATAR_MAP.get(avatarId) ?? null;
}