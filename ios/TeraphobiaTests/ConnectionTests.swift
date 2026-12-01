import SocketIO
import Testing
@testable import Teraphobia

@MainActor
struct ConnectionTests {
    // Leftover polling requests can break each new connection and keep an unlocked phone on Reconnecting.
    // This checks the real engine, because the library compares options by name and ignores their values.
    @Test func connectsByWebSocketOnly() throws {
        let manager = RoomClient.makeManager()
        manager.connect()
        defer { manager.disconnect() }
        let engine = try #require(manager.engine as? SocketEngine)
        #expect(engine.forceWebsockets)
    }
}
