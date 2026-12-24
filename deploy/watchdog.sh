#!/usr/bin/env bash
# RoleRadar watchdog. Runs as root every 10 minutes (roleradar-watchdog.timer).
# Checks that polling runs, boards answer, the bot is alive and .env is readable by the service user.
# - Problems go to Telegram once when they start, every 3 hours while they last, and once when cleared.
# - HEALTHCHECK_URL in .env (optional, healthchecks.io): pinged when all is well, /fail with the problem text
#   otherwise. If the VPS itself dies the pings stop and healthchecks.io emails: the case Telegram cannot cover.
set -uo pipefail

APP=/opt/roleradar
STATE_DIR=/var/lib/roleradar-watchdog
mkdir -p "$STATE_DIR"

envval() { sed -nE "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*[\"']?([^\"']*)[\"']?[[:space:]]*$/\1/p" "$APP/.env" | tail -1; }
TOKEN=$(envval TELEGRAM_BOT_TOKEN)
CHAT=$(envval TELEGRAM_CHAT_ID)
HC=$(envval HEALTHCHECK_URL)

problems=()

# 1. .env readable by the service user (outage 2026-11-25: rsync left it owned by uid 501).
sudo -u roleradar test -r "$APP/.env" || problems+=(".env is not readable by roleradar: run deploy/install.sh")

# 2. A finished polling cycle within the last 45 minutes (timer: every 15).
last=$(journalctl -u roleradar-poll --since "-45min" -g "boards ok" -o cat --no-pager 2>/dev/null | tail -1)
if [[ -z "$last" ]]; then
  if [[ "$(systemctl show -p ActiveState --value roleradar-poll.service)" != activating ]]; then
    problems+=("no finished poll cycle in 45 min (poll: $(systemctl show -p Result --value roleradar-poll.service))")
  fi
else
  # "150/167 boards ok, ..." : alert when more than 10% of boards fail in the last cycle
  if [[ "$last" =~ ([0-9]+)/([0-9]+)\ boards\ ok ]]; then
    ok=${BASH_REMATCH[1]}; all=${BASH_REMATCH[2]}
    (( all > 0 && ok * 10 < all * 9 )) && problems+=("only $ok/$all boards answered in the last cycle")
  fi
fi
systemctl is-active -q roleradar-poll.timer || problems+=("roleradar-poll.timer is not active")

# 2b. A cycle that crashed since the last check (one failed run used to go unnoticed between good ones).
journalctl -u roleradar-poll --since "-11min" -g "Failed with result" -q --no-pager 2>/dev/null | grep -q . \
  && problems+=("a poll cycle failed in the last 10 min: journalctl -u roleradar-poll")

# 2c. Alerts that passed their track but did not reach Telegram, and postings the cycle could not handle
#     (data/health.json, written at the end of every cycle by src/core/health.ts).
if [[ -f "$APP/data/health.json" ]]; then
  read -r unsent jerr < <(python3 -c 'import json,sys; h=json.load(open(sys.argv[1])); print(h.get("unsent",0), h.get("jobErrors",0))' "$APP/data/health.json" 2>/dev/null || echo "0 0")
  (( unsent > 0 )) && problems+=("$unsent alert(s) passed the score but are not in Telegram yet (outbox retries every cycle)")
  (( jerr > 0 )) && problems+=("last poll cycle skipped $jerr posting(s) on errors: journalctl -u roleradar-poll | grep '✗'")
fi

# 3. Bot alive and not in a restart loop.
if ! systemctl is-active -q roleradar-bot; then
  problems+=("roleradar-bot is $(systemctl is-active roleradar-bot)")
else
  n=$(systemctl show -p NRestarts --value roleradar-bot)
  prev=$(cat "$STATE_DIR/bot_restarts" 2>/dev/null || echo "$n")
  echo "$n" >"$STATE_DIR/bot_restarts"
  (( n - prev >= 3 )) && problems+=("roleradar-bot restarted $((n - prev)) times in 10 min")
fi

# 3b. SQLite database backup from the last two days (roleradar-backup.timer, nightly).
if grep -qE '^[[:space:]]*STORE[[:space:]]*=[[:space:]]*sqlite' "$APP/.env"; then
  [[ -n "$(find "$APP/data/backups" -name 'roleradar-*.db.gz' -mtime -2 2>/dev/null | head -1)" ]] \
    || problems+=("no database backup in the last 2 days: systemctl status roleradar-backup")
fi

# 4. Disk.
use=$(df --output=pcent / | tail -1 | tr -dc 0-9)
(( use >= 90 )) && problems+=("disk / is ${use}% full")

# ---- report ----
now=$(date +%s)
host=$(hostname)
tg() {
  [[ -n "$TOKEN" && -n "$CHAT" ]] || return 0
  curl -fsS -m 20 -o /dev/null "https://api.telegram.org/bot$TOKEN/sendMessage" \
    --data-urlencode "chat_id=$CHAT" --data-urlencode "text=$1" --data-urlencode "disable_web_page_preview=true" || true
}

if [[ "${1:-}" == --test ]]; then  # check the alert path without touching state
  tg "🧪 RoleRadar watchdog test ($host): alerts reach this chat. Current problems: ${#problems[@]}."
  echo "test sent; problems: ${#problems[@]}"; printf '%s\n' "${problems[@]}"; exit 0
fi

if (( ${#problems[@]} )); then
  text=$(printf '• %s\n' "${problems[@]}")
  [[ -n "$HC" ]] && curl -fsS -m 15 -o /dev/null --retry 2 --data-raw "$text" "$HC/fail" || true
  since=$(cat "$STATE_DIR/down_since" 2>/dev/null || true)
  sent=$(cat "$STATE_DIR/last_alert" 2>/dev/null || echo 0)
  if [[ -z "$since" ]]; then
    echo "$now" >"$STATE_DIR/down_since"
    tg "⚠️ RoleRadar ($host):"$'\n'"$text"
    echo "$now" >"$STATE_DIR/last_alert"
  elif (( now - sent >= 3 * 3600 )); then
    tg "⚠️ RoleRadar still failing since $(date -u -d "@$since" '+%H:%M UTC %d.%m'):"$'\n'"$text"
    echo "$now" >"$STATE_DIR/last_alert"
  fi
  printf '%s\n' "${problems[@]}" >&2
  exit 0
fi

[[ -n "$HC" ]] && curl -fsS -m 15 -o /dev/null --retry 2 "$HC" || true
if [[ -f "$STATE_DIR/down_since" ]]; then
  since=$(cat "$STATE_DIR/down_since")
  tg "✅ RoleRadar is back (was failing for $(( (now - since) / 60 )) min)."
  rm -f "$STATE_DIR/down_since" "$STATE_DIR/last_alert"
fi
echo "ok: ${last:-poll running}"
