# Deploy on a plain VPS (file store, no Supabase / trigger.dev)

From the laptop (needs the VPS key in ssh-agent):

```bash
rsync -az --delete --exclude node_modules --exclude data --exclude site --exclude .git --exclude .trigger \
  ~/Development/RoleRadar/ NL:/opt/roleradar/
ssh NL 'bash /opt/roleradar/deploy/install.sh'
```

`.env` and `config/resume.md` are git-ignored but ARE synced by rsync (they live in the working copy).
`.env` on the VPS needs: `STORE=file`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, optionally `ANTHROPIC_API_KEY`.

- `roleradar-poll.timer` runs one cycle every 15 min; the first cycle stores a baseline and sends nothing.
- `roleradar-digest.timer` sends a morning digest (last 24h) at 07:30 Belgrade.
- `roleradar-bot.service` long-polls Telegram for the Prepare package / Applied / Skip buttons and `/recent [hours] [limit]`, `/night`, `/stats`, `/prep [url]`.
- Application packages: the bot only queues them (`data/prep-queue.json`); a worker elsewhere takes them with
  `ssh NL 'cd /opt/roleradar && sudo -u roleradar npm run cli --silent -- prep claim'` and reports back with `prep done|fail <id>` (JSON on stdin).
- Ad hoc from the laptop: `ssh NL 'cd /opt/roleradar && sudo -u roleradar npm run cli --silent -- digest 12 --dry'`.
- State: `/opt/roleradar/data/state.json`. Logs: `journalctl -u roleradar-poll -u roleradar-bot`.
- Update: rerun the rsync and `systemctl restart roleradar-bot` (or rerun `deploy/install.sh`, it is idempotent).
- Known limit of the file store: the bot and the poll are separate processes writing the same JSON. The bot re-reads the file per update, but a button pressed while a poll cycle is running (~45 s every 15 min) can be overwritten by that cycle's save. Supabase store has no such race.
- One-off backlog after a filter change or new boards (the poll only matches jobs when they first appear): stop the writers, run, start again.
  `ssh NL 'systemctl stop roleradar-poll.timer roleradar-bot; while [ "$(systemctl show -p ActiveState --value roleradar-poll.service)" != inactive ]; do sleep 5; done; cd /opt/roleradar && sudo -u roleradar npm run cli --silent -- backlog; systemctl start roleradar-poll.timer roleradar-bot'`
  A running oneshot poll is "activating", not "active", so wait on ActiveState rather than `is-active`.
  (`backlog --dry` scores but sends nothing.)
