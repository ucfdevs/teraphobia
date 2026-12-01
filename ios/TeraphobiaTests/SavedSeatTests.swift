import Testing
@testable import Teraphobia

// The saved seat lives in the real Keychain, so these run one at a time.
@MainActor
@Suite(.serialized)
struct SavedSeatTests {
    private let seat = RoomClient.SavedSeat(code: "ABCD", displayName: "Gui", rejoinToken: "token")
    private let monster = Monster(monsterType: .witch, seatID: "s2")

    @Test func savedSeatComesBack() {
        RoomClient.saveSeat(seat)
        #expect(RoomClient.savedSeat() == seat)
        RoomClient.clearSeat()
    }

    @Test func clearRemovesTheSeat() {
        RoomClient.saveSeat(seat)
        RoomClient.clearSeat()
        #expect(RoomClient.savedSeat() == nil)
    }

    @Test func leaveClearsTheSeat() {
        RoomClient.saveSeat(seat)
        RoomClient().leave()
        #expect(RoomClient.savedSeat() == nil)
    }

    // In the game, reconnecting to it, or reopening the app: the host never came back, so it's back to Join (#117).
    @Test(arguments: [(true, false), (true, true), (false, true)])
    func abandonedGameGoesBackToJoinAndSaysWhy(joined: Bool, reconnecting: Bool) {
        RoomClient.saveSeat(seat)
        let client = RoomClient()
        client.joined = joined
        client.reconnecting = reconnecting
        client.endGame(GameOver(endReason: .abandoned, hunches: [], monster: monster, rounds: 2, winner: nil))

        #expect(!client.joined)
        #expect(!client.reconnecting)
        #expect(client.gameOver == nil)
        #expect(client.roomError == "The host left, so the game ended")
        #expect(RoomClient.savedSeat() == nil)
    }

    // In the lobby, or reconnecting to it: the server closed the room, so it's back to Join.
    @Test(arguments: [false, true])
    func closedLobbyGoesBackToJoinAndSaysWhy(reconnecting: Bool) {
        RoomClient.saveSeat(seat)
        let client = RoomClient()
        client.joined = true
        client.reconnecting = reconnecting

        #expect(client.closeLobby(ServerError(code: .roomNotFound, event: nil, message: "This room has closed")))
        #expect(!client.joined)
        #expect(!client.reconnecting)
        #expect(client.roomError == "The room closed")
        #expect(RoomClient.savedSeat() == nil)
    }

    // A wrong code on the Join screen, a game already dealt, another error, or a failed retry isn't a closed lobby.
    @Test func otherErrorsDoNotCloseTheLobby() {
        let roomNotFound = ServerError(code: .roomNotFound, event: "room:join", message: "No room with that code")
        let client = RoomClient()
        #expect(!client.closeLobby(roomNotFound))

        client.joined = true
        #expect(!client.closeLobby(nil))
        #expect(!client.closeLobby(ServerError(code: .invalidRejoinToken, event: "room:join", message: "That seat is no longer yours")))

        let costume = Costume(hat: .crown, item: .lantern, mask: .dominoMask)
        client.you = YouRole(costume: costume, monsterType: nil, role: .villager, seatID: "s1")
        #expect(!client.closeLobby(roomNotFound))
        #expect(client.joined)
        #expect(client.roomError == nil)
    }

    @Test func finishedGameStaysOnGameOver() {
        RoomClient.saveSeat(seat)
        let client = RoomClient()
        client.joined = true
        let over = GameOver(endReason: .banished, hunches: [], monster: monster, rounds: 2, winner: .villagers)
        client.endGame(over)

        #expect(client.joined)
        #expect(client.gameOver == over)
        #expect(client.roomError == nil)
        #expect(RoomClient.savedSeat() == nil)
    }

    @Test func seatDoesNotTouchTheSession() {
        let session = Keychain.load()
        RoomClient.saveSeat(seat)
        RoomClient.clearSeat()
        #expect(Keychain.load() == session)
    }
}
