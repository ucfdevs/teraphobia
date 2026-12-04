import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// Runs scripts/deploy.sh against a throwaway checkout, with fake npm, npx and pm2 on PATH. The real node and git
// are used, as on the Droplet.
const DEPLOY = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'deploy.sh')

// A pm2 whose daemon may not be running yet. Like the real one, the first command then prints a notice line on
// stdout before its own output (#168's deploy failed on this), and jlist writes its JSON last with no newline.
const FAKE_PM2 = `#!/usr/bin/env bash
S="$FAKE_PM2_DIR"
echo "$*" >> "$S/calls"
if [ ! -f "$S/running" ]; then
  echo "[PM2] Spawning PM2 daemon with pm2_home=$S"
  touch "$S/running"
fi
case "$1" in
  ping) echo "{ msg: 'pong' }" ;;
  jlist)
    if [ -f "$S/notice" ]; then echo ">>>> In-memory PM2 is out-of-date, do:"; fi
    if [ -f "$S/app" ]; then
      printf '[{"name":"teraphobia-backend","pm2_env":{"pm_out_log_path":"%s"}}]' "$S/out.log"
    else
      printf '[]'
    fi ;;
  resurrect) if [ -f "$S/dump" ]; then cp "$S/dump" "$S/app"; fi ;;
  restart) echo "Server listening on port 4000 (commit $(git rev-parse HEAD))" >> "$S/out.log" ;;
esac
`

let dir: string
let checkout: string
let pm2: string
let commit: string

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

function write(path: string, text: string, mode = 0o644) {
  writeFileSync(path, text)
  chmodSync(path, mode)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deploy-test-'))
  const origin = join(dir, 'origin.git')
  checkout = join(dir, 'checkout')
  pm2 = join(dir, 'pm2')
  const bin = join(dir, 'bin')
  for (const d of [pm2, bin]) mkdirSync(d)

  git(dir, 'init', '--quiet', '--bare', '--initial-branch=main', origin)
  git(dir, 'clone', '--quiet', origin, checkout)
  mkdirSync(join(checkout, 'server'))
  writeFileSync(join(checkout, 'server', 'package.json'), '{}\n')
  git(checkout, 'checkout', '--quiet', '-b', 'main')
  git(checkout, 'add', '.')
  git(checkout, 'commit', '--quiet', '-m', 'first')
  git(checkout, 'push', '--quiet', 'origin', 'main')
  commit = git(checkout, 'rev-parse', 'HEAD')

  write(join(bin, 'npm'), '#!/usr/bin/env bash\n', 0o755)
  write(join(bin, 'npx'), '#!/usr/bin/env bash\nmkdir -p dist.next\n', 0o755)
  write(join(bin, 'pm2'), FAKE_PM2, 0o755)
  write(join(pm2, 'out.log'), 'Server listening on port 4000 (commit old)\n')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function deploy() {
  const result = spawnSync('bash', [DEPLOY, commit, checkout], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_PM2_DIR: pm2 },
  })
  return { status: result.status, out: result.stdout, err: result.stderr }
}

const pm2Calls = () => (existsSync(join(pm2, 'calls')) ? readFileSync(join(pm2, 'calls'), 'utf8') : '')

describe('deploy.sh and pm2', () => {
  it('deploys when the pm2 daemon is already running', () => {
    write(join(pm2, 'running'), '')
    write(join(pm2, 'app'), '')

    const { status, out, err } = deploy()
    expect(err).toBe('')
    expect(status).toBe(0)
    expect(out).toContain(`Server is up on ${commit}`)
  })

  it('starts a stopped pm2 daemon before reading its app list', () => {
    write(join(pm2, 'app'), '')

    const { status, out, err } = deploy()
    expect(err).not.toContain('SyntaxError')
    expect(status).toBe(0)
    expect(out).toContain(`Server is up on ${commit}`)
  })

  it('brings back the saved app when pm2 starts with none, as after a reboot', () => {
    write(join(pm2, 'dump'), '')

    const { status, out } = deploy()
    expect(status).toBe(0)
    expect(pm2Calls()).toContain('resurrect')
    expect(out).toContain(`Server is up on ${commit}`)
  })

  it('says how to start the app when pm2 has none saved', () => {
    const { status, err } = deploy()
    expect(status).toBe(1)
    expect(err).not.toContain('SyntaxError')
    expect(err).toContain('pm2 has no app named teraphobia-backend')
    expect(pm2Calls()).not.toContain('restart')
  })

  it('reads the app list when pm2 prints a notice before it', () => {
    write(join(pm2, 'running'), '')
    write(join(pm2, 'app'), '')
    write(join(pm2, 'notice'), '')

    const { status, err } = deploy()
    expect(err).not.toContain('SyntaxError')
    expect(status).toBe(0)
  })
})
