// The git commit this server runs, so the startup log shows exactly what is deployed (#126).

import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

// Asks git in the server's own folder, so it works from src/ under tsx and from dist/ after a build.
function headCommit() {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: dirname(fileURLToPath(import.meta.url)),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
}

// GIT_COMMIT wins, for a server run without a checkout. A missing git or checkout gives "unknown"
// instead of stopping the server.
export function serverCommit(env: NodeJS.ProcessEnv = process.env, git: () => string = headCommit) {
  if (env.GIT_COMMIT) return env.GIT_COMMIT
  try {
    return git() || 'unknown'
  } catch {
    return 'unknown'
  }
}
