#!/usr/bin/env bash
set -euo pipefail

umask 077
caller_pwd="$PWD"
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
source_path="${1:-}"
target_spec="${2:-workbench}"
if [[ -z "$source_path" || ( $# -ge 2 && -z "${2:-}" ) || $# -gt 3 || ( $# -eq 3 && "$3" != "--dry-run" ) ]]; then
  echo "usage: $0 /path/to/backup.db[.enc] [workbench|identity|workspace:<id>] [--dry-run]" >&2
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
data_dir="${AIW_DATA_DIR:-$(node --env-file-if-exists=.env.local -p 'process.env.AIW_DATA_DIR || "./data"')}"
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
    echo "usage: $0 /path/to/backup.db[.enc] [workbench|identity|workspace:<id>] [--dry-run]" >&2
    exit 2
    ;;
esac

target_id="$target_spec"
if [[ "$target_id" == workbench ]]; then target_id=workspace:1; fi
selection=implicit
if (( $# >= 2 )); then selection=explicit; fi
scratch="$(mktemp -d "${TMPDIR:-/tmp}/aiw-restore.XXXXXXXX")"
tmp_target=""
tmp_pre_plain=""
services=()
cleanup() {
  rm -f -- "$scratch"/{decrypted,checked}.db{,-journal,-wal,-shm}
  rmdir -- "$scratch" || echo "could not remove restore scratch directory" >&2
  if [[ -n "$tmp_target" && -f "$tmp_target" ]]; then rm -f -- "$tmp_target"; fi
  if [[ -n "$tmp_pre_plain" && -f "$tmp_pre_plain" ]]; then rm -f -- "$tmp_pre_plain"; fi
  if ((${#services[@]})); then systemctl --user start "${services[@]}"; fi
}
trap cleanup EXIT

restore_source="$source_path"
if node --import=tsx "$repo_root/scripts/backup-crypto.ts" is-encrypted "$source_path" 2>/dev/null; then
  tmp_decrypted="$scratch/decrypted.db"
  node --env-file-if-exists="$repo_root/.env.local" --import=tsx "$repo_root/scripts/backup-crypto.ts" decrypt "$source_path" "$tmp_decrypted"
  restore_source="$tmp_decrypted"
fi

# Validate the exact copy that will be installed, before touching services or live data.
checked="$scratch/checked.db"
escaped_checked="${checked//\'/\'\'}"
sqlite3 -readonly "$restore_source" 'PRAGMA integrity_check;' | grep -qx 'ok'
sqlite3 -readonly -cmd '.timeout 5000' "$restore_source" "VACUUM INTO '$escaped_checked'"
node --import=tsx "$repo_root/scripts/backup-crypto.ts" validate "$checked" "$target_id" "$selection"
echo "restore target: $database"
if [[ "${3:-}" == "--dry-run" ]]; then exit 0; fi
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
  node --env-file-if-exists="$repo_root/.env.local" --import=tsx "$repo_root/scripts/backup-crypto.ts" encrypt "$tmp_pre_plain" "$database.before-restore-$pre_stamp.db.enc" "$target_id"
  chmod 600 "$database.before-restore-$pre_stamp.db.enc"
  rm -f -- "$tmp_pre_plain"
  tmp_pre_plain=""
fi
tmp_target="$(mktemp "$database.restoring.XXXXXXXX")"
cp -- "$checked" "$tmp_target"
chmod 600 "$tmp_target"
rm -f -- "$database-wal" "$database-shm"
mv -f -- "$tmp_target" "$database"
tmp_target=""
echo "restored: $database"
