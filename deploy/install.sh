#!/usr/bin/env bash
# Run ON the VPS as root after the repo is synced to /opt/roleradar (see deploy/README.md).
set -euo pipefail
cd /opt/roleradar
id roleradar >/dev/null 2>&1 || useradd --system --home /opt/roleradar --shell /usr/sbin/nologin roleradar
mkdir -p data
chown -R roleradar:roleradar /opt/roleradar
chmod 600 .env
sudo -u roleradar npm ci --no-audit --no-fund  # dev deps included: the services run TypeScript via tsx
# Headless Chromium for careers sites behind a bot check (src/ats/browser.ts: IBM details, `render` profiles).
# Outside /opt/roleradar so rsync --delete never removes it; system libraries via --with-deps (apt).
if ! ls /opt/roleradar-browsers 2>/dev/null | grep -q '^chromium'; then
  PLAYWRIGHT_BROWSERS_PATH=/opt/roleradar-browsers npx --yes playwright-core install --with-deps chromium
  chmod -R a+rX /opt/roleradar-browsers
fi
cp deploy/roleradar-poll.service deploy/roleradar-poll.timer deploy/roleradar-bot.service deploy/roleradar-digest.service deploy/roleradar-digest.timer deploy/roleradar-watchdog.service deploy/roleradar-watchdog.timer deploy/roleradar-sweep.service deploy/roleradar-sweep.timer deploy/roleradar-backup.service deploy/roleradar-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now roleradar-poll.timer roleradar-digest.timer roleradar-watchdog.timer roleradar-sweep.timer roleradar-backup.timer roleradar-bot.service
systemctl restart roleradar-bot.service
systemctl list-timers "roleradar-*" --no-pager
echo "installed. logs: journalctl -u roleradar-poll -u roleradar-bot -f"
