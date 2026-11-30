import SwiftUI

// The preset profile avatars (FR-15). AvatarID is generated from shared/schemas, so web and iOS save the same ids
// and an avatar picked on one shows on the other (#114). Names match the web picker.
extension AvatarID: CaseIterable, Identifiable {
    // Villagers first, then Monsters, as on the web.
    public static let allCases: [AvatarID] = [
        .villagerLantern, .villagerScholar, .villagerWatchman, .villagerHerbalist,
        .monsterVampire, .monsterWitch, .monsterWerewolf,
    ]

    public var id: String { rawValue }

    var name: String {
        switch self {
        case .villagerLantern: "Lantern Keeper"
        case .villagerScholar: "Town Scholar"
        case .villagerWatchman: "Night Watchman"
        case .villagerHerbalist: "Herbalist"
        case .monsterVampire: "Vampire"
        case .monsterWitch: "Witch"
        case .monsterWerewolf: "Werewolf"
        }
    }

    var symbol: String {
        switch self {
        case .villagerLantern: "flame.fill"
        case .villagerScholar: "scroll.fill"
        case .villagerWatchman: "binoculars.fill"
        case .villagerHerbalist: "leaf.fill"
        case .monsterVampire: "drop.fill"
        case .monsterWitch: "wand.and.stars"
        case .monsterWerewolf: "pawprint.fill"
        }
    }
}

// An avatar's icon in a red circle: big on Profile, card-sized in the lobby.
struct AvatarBadge: View {
    let avatar: AvatarID
    var size: CGFloat = 76

    var body: some View {
        Image(systemName: avatar.symbol)
            .font(.system(size: size * 0.46))
            .foregroundStyle(Theme.text)
            .frame(width: size, height: size)
            .background(Theme.blood.opacity(0.85), in: Circle())
            .overlay(Circle().strokeBorder(Theme.border, lineWidth: Theme.borderWidth))
            .contentTransition(.symbolEffect(.replace))
    }
}

#Preview {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 80))], spacing: 16) {
        ForEach(AvatarID.allCases) { avatar in
            AvatarBadge(avatar: avatar)
        }
    }
    .padding(Theme.gutter)
    .gameBackground(.plain)
}
