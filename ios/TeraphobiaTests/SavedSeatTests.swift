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

    // In the game, reconnecting to it, or reopening the app: the host ended or left it, so it's back to Join (#117).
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
        #expect(client.roomError == "The host ended or left the game")
        #expect(RoomClient.savedSeat() == nil)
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
