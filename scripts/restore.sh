#!/usr/bin/env bash
set -euo pipefail

umask 077
caller_pwd="$PWD"
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
source_path="${1:-}"
target_spec="${2:-workbench}"
if [[ -z "$source_path" ]]; then
  echo "usage: $0 /path/to/backup.db[.enc] [workbench|identity|workspace:<id>]" >&2
  exit 2
fi
case "$source_path" in
  /*) ;;
  *) source_path="$caller_pwd/$source_path" ;;
esac
if [[ ! -f "$source_path" ]]; then
  echo "backup file not found: $source_path" >&2
  exit 2
fi

cd "$repo_root"
data_dir="${AIW_DATA_DIR:-./data}"
if [[ -n "${AIW_DATA_DIR:-}" && "$data_dir" != /* ]]; then data_dir="$caller_pwd/$data_dir"; fi

case "$target_spec" in
  workbench)
    database="$data_dir/workbench.db"
    ;;
  identity)
    database="$data_dir/identity.db"
    ;;
  workspace:*)
    workspace_id="${target_spec#workspace:}"
    if [[ ! "$workspace_id" =~ ^[1-9][0-9]*$ ]]; then
      echo "invalid workspace target: $target_spec" >&2
      exit 2
    fi
    if [[ "$workspace_id" == "1" ]]; then
      database="$data_dir/workbench.db"
    else
      database="$data_dir/workspaces/$workspace_id/workbench.db"
    fi
    ;;
  *)
    echo "usage: $0 /path/to/backup.db[.enc] [workbench|identity|workspace:<id>]" >&2
    exit 2
    ;;
esac

tmp_decrypted=""
tmp_target=""
tmp_pre_plain=""
services=()
cleanup() {
  if [[ -n "$tmp_decrypted" && -f "$tmp_decrypted" ]]; then rm -f -- "$tmp_decrypted"; fi
  if [[ -n "$tmp_target" && -f "$tmp_target" ]]; then rm -f -- "$tmp_target"; fi
  if [[ -n "$tmp_pre_plain" && -f "$tmp_pre_plain" ]]; then rm -f -- "$tmp_pre_plain"; fi
  if ((${#services[@]})); then systemctl --user start "${services[@]}"; fi
}
trap cleanup EXIT

restore_source="$source_path"
if node --import=tsx "$repo_root/scripts/backup-crypto.ts" is-encrypted "$source_path" 2>/dev/null; then
  tmp_decrypted="$(mktemp "${TMPDIR:-/tmp}/aiw-restore-decrypted-XXXXXX.db")"
  rm -f -- "$tmp_decrypted"
  node --env-file-if-exists="$repo_root/.env.local" --import=tsx "$repo_root/scripts/backup-crypto.ts" decrypt "$source_path" "$tmp_decrypted"
  chmod 600 "$tmp_decrypted" 2>/dev/null || true
  restore_source="$tmp_decrypted"
fi

sqlite3 "$restore_source" 'PRAGMA integrity_check;' | grep -qx 'ok'
mkdir -p "$(dirname "$database")"
chmod 700 "$(dirname "$database")" 2>/dev/null || true

for service in ai-workbench-web.service ai-workbench-worker.service; do
  if systemctl --user is-active --quiet "$service" 2>/dev/null; then
    services+=("$service")
    systemctl --user stop "$service"
  fi
done
if pgrep -f '[n]ext (dev|start).*--port 3100' >/dev/null || pgrep -f '[w]orker/index.ts' >/dev/null; then
  echo "web or worker is still running outside systemd; stop it before restoring" >&2
  exit 1
fi
if [[ -f "$database" ]]; then
  pre_stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
  tmp_pre_plain="$database.before-restore-$pre_stamp.tmp"
  escaped_pre="${tmp_pre_plain//\'/\'\'}"
  sqlite3 -cmd '.timeout 5000' "$database" "VACUUM INTO '$escaped_pre'"
  chmod 600 "$tmp_pre_plain"
  if node --env-file-if-exists="$repo_root/.env.local" --import=tsx "$repo_root/scripts/backup-crypto.ts" encrypt "$tmp_pre_plain" "$database.before-restore-$pre_stamp.db.enc" 2>/dev/null; then
    chmod 600 "$database.before-restore-$pre_stamp.db.enc"
    rm -f -- "$tmp_pre_plain"
    tmp_pre_plain=""
  else
    mv -f -- "$tmp_pre_plain" "$database.before-restore-$pre_stamp"
    chmod 600 "$database.before-restore-$pre_stamp"
    tmp_pre_plain=""
  fi
fi
tmp_target="$database.restoring-$$.tmp"
escaped_tmp="${tmp_target//\'/\'\'}"
sqlite3 -cmd '.timeout 5000' "$restore_source" "VACUUM INTO '$escaped_tmp'"
chmod 600 "$tmp_target"
rm -f -- "$database-wal" "$database-shm"
mv -f -- "$tmp_target" "$database"
tmp_target=""
echo "restored: $database"
