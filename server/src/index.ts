import { createServer } from 'node:http'
import mongoose from 'mongoose'
import { createApp } from './app.js'
import { buildIndexes } from './lib/indexes.js'
import { serverCommit } from './lib/version.js'
import { AuthToken } from './models/authToken.js'
import { Game } from './models/game.js'
import { GamePlayer } from './models/gamePlayer.js'
import { User } from './models/user.js'
import { createSocketServer } from './sockets/rooms.js'

const { MONGODB_URI, JWT_SECRET, PORT = '4000' } = process.env

if (!MONGODB_URI || !JWT_SECRET) {
  throw new Error('MONGODB_URI and JWT_SECRET must be set')
}

await mongoose.connect(MONGODB_URI)
// A broken index is logged, not fatal: the game keeps running while someone fixes the data.
await buildIndexes([User, AuthToken, Game, GamePlayer])

// Express and socket.io share one port. Nginx is the only public entry point, so the API stays on localhost.
const server = createServer(createApp())
createSocketServer(server)
server.listen(Number(PORT), '127.0.0.1', () => {
  // The deploy (server/scripts/deploy.sh) waits for this line with the commit it just checked out.
  console.log(`API and sockets listening on 127.0.0.1:${PORT} (commit ${serverCommit()})`)
})
