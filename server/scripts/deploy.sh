#!/usr/bin/env bash
# Deploys the server on the Droplet (#126). CI streams this file over SSH after every push to main:
#
#   ssh droplet bash -s -- <commit> <checkout dir> < server/scripts/deploy.sh
#
# so the script that runs is always the one from the commit being deployed. It refuses to deploy over
# local changes, so the Droplet can't drift from main again: fix things on main, never in place.
set -euo pipefail

COMMIT=${1:?usage: deploy.sh <commit> <checkout dir>}
CHECKOUT=${2:?usage: deploy.sh <commit> <checkout dir>}
APP=${PM2_APP:-teraphobia-backend}

# Non-interactive SSH shells skip the login profile, so load nvm if Node was installed with it.
if ! command -v npm >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh"
fi

cd "$CHECKOUT"
echo "Deploying $COMMIT to $CHECKOUT"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "The checkout has local changes. Put them on main or discard them (git checkout -- .), then rerun the deploy:" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

git fetch --quiet origin main
if [ -n "$(git rev-list origin/main..HEAD)" ]; then
  echo "The checkout has commits that aren't on main. Push them or drop them, then rerun the deploy:" >&2
  git log --oneline origin/main..HEAD >&2
  exit 1
fi
if ! git merge-base --is-ancestor "$COMMIT" origin/main; then
  echo "$COMMIT is not on origin/main." >&2
  exit 1
fi
# Exactly the commit CI tested. Rerunning an older workflow deploys that older commit (a rollback).
git checkout --quiet -B main "$COMMIT"

cd server
# --include=dev: tsc is a dev dependency, and NODE_ENV=production would otherwise skip it.
npm ci --include=dev --no-audit --no-fund
# Build next to the running dist/ and swap it in only once tsc succeeds, so a failed build leaves the
# live server alone. A fresh folder also drops files whose source was deleted.
rm -rf dist.next
npx tsc --outDir dist.next
rm -rf dist
mv dist.next dist

# The app's log file. jlist prints its JSON on the last line. A notice can come first, such as the one pm2
# prints when it has to start its daemon, which broke #168's deploy.
app_log() {
  pm2 jlist | tail -n 1 | node -e '
    const apps = JSON.parse(require("fs").readFileSync(0, "utf8"))
    const app = apps.find((a) => a.name === process.argv[1])
    if (app) console.log(app.pm2_env.pm_out_log_path)
  ' "$APP"
}

# Read the log from the end of what's there now, so an old line can't pass for this start.
LOG=$(app_log)
if [ -z "$LOG" ]; then
  # After a reboot pm2 starts with no apps. Bring back the ones it saved, if any.
  pm2 resurrect >/dev/null || true
  LOG=$(app_log)
fi
if [ -z "$LOG" ]; then
  echo "pm2 has no app named $APP. Start it once by hand from $CHECKOUT/server: pm2 start npm --name $APP -- start" >&2
  exit 1
fi
OFFSET=$(wc -c <"$LOG" 2>/dev/null || echo 0)

pm2 restart "$APP" --update-env

# The server logs its commit once Mongo is connected and it's listening.
for _ in $(seq 1 30); do
  if tail -c +"$((OFFSET + 1))" "$LOG" 2>/dev/null | grep -q "listening.*(commit $COMMIT)"; then
    echo "Server is up on $COMMIT"
    exit 0
  fi
  sleep 2
done

echo "The server didn't report commit $COMMIT within 60 seconds. Recent errors:" >&2
pm2 logs "$APP" --err --lines 40 --nostream >&2 || true
exit 1
