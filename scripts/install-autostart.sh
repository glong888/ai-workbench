#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
npm_bin="$(command -v npm)"
node_bin="$(command -v node)"
runtime_path="$(dirname "$node_bin"):$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
"$npm_bin" --prefix "$root" run build
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
cat > "$unit_dir/ai-workbench-web.service" <<EOF
[Unit]
Description=AI Workbench web
After=network-online.target

[Service]
UMask=0077
WorkingDirectory=$root
EnvironmentFile=-$root/.env.local
Environment=PATH=$runtime_path
ExecStart=$npm_bin run start
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
cat > "$unit_dir/ai-workbench-worker.service" <<EOF
[Unit]
Description=AI Workbench worker
After=network-online.target

[Service]
UMask=0077
WorkingDirectory=$root
EnvironmentFile=-$root/.env.local
Environment=PATH=$runtime_path
ExecStart=$npm_bin run worker
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
cat > "$unit_dir/ai-workbench-backup.service" <<EOF
[Unit]
Description=AI Workbench SQLite backup

[Service]
Type=oneshot
UMask=0077
WorkingDirectory=$root
Environment=PATH=$runtime_path
EnvironmentFile=-$root/.env.local
ExecStart=$root/scripts/backup.sh
EOF
cat > "$unit_dir/ai-workbench-backup.timer" <<EOF
[Unit]
Description=Daily AI Workbench database backup

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true
RandomizedDelaySec=5m
Unit=ai-workbench-backup.service

[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable ai-workbench-web.service ai-workbench-worker.service ai-workbench-backup.timer
systemctl --user restart ai-workbench-web.service ai-workbench-worker.service ai-workbench-backup.timer
echo "installed and restarted ai-workbench web, worker, and daily backup timer"
