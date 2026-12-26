#!/usr/bin/env bash
set -euo pipefail

caller_pwd="$PWD"
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_root"
umask 077

data_dir="${AIW_DATA_DIR:-$(node --env-file-if-exists=.env.local -p 'process.env.AIW_DATA_DIR || "./data"')}"
backup_dir="${AIW_BACKUP_DIR:-$(node --env-file-if-exists=.env.local -p 'process.env.AIW_BACKUP_DIR || "./backups"')}"
if [[ -n "${AIW_DATA_DIR:-}" && "$data_dir" != /* ]]; then data_dir="$caller_pwd/$data_dir"; fi
if [[ -n "${AIW_BACKUP_DIR:-}" && "$backup_dir" != /* ]]; then backup_dir="$caller_pwd/$backup_dir"; fi
[[ -d "$data_dir" ]] || { echo "backup failed: data directory not found" >&2; exit 1; }
mkdir -p "$backup_dir"
chmod 700 "$data_dir" "$backup_dir" 2>/dev/null || true

stamp="$(date -u +%Y%m%dT%H%M%SZ)-$$"
tmp_files=()
discovered=0
completed=0
skipped=0
manifest="$backup_dir/.last-complete-targets"
inventory="$backup_dir/.targets-$stamp.tmp"
tmp_files+=("$inventory")
cleanup() {
  echo "backup summary: found=$discovered completed=$completed skipped=$skipped failed=$((discovered-completed))" >&2
  for f in "${tmp_files[@]:-}"; do
    if [[ -n "$f" && -f "$f" ]]; then rm -f -- "$f"; fi
  done
}
trap cleanup EXIT

file_mtime() {
  stat -c '%Y' "$1" 2>/dev/null || stat -f '%m' "$1"
}

harden_db_files() {
  local db="$1" dir
  dir="$(dirname "$db")"
  chmod 700 "$dir" 2>/dev/null || true
  for f in "$db" "$db-wal" "$db-shm"; do
    [[ -f "$f" ]] && chmod 600 "$f" 2>/dev/null || true
  done
}

prune_backups() {
  local directory="$1" name="$2" file mtime line index
  local -a entries=() sorted=()
  shopt -s nullglob
  for file in "$directory/$name-"*.db.enc "$directory/$name-"*.db; do
    [[ -f "$file" ]] || continue
    mtime="$(file_mtime "$file")"
    entries+=("$(printf '%020d\t%s' "$mtime" "$file")")
  done
  shopt -u nullglob
  ((${#entries[@]} > 14)) || return 0
  while IFS= read -r line; do
    sorted+=("$line")
  done < <(printf '%s\n' "${entries[@]}" | LC_ALL=C sort -r)
  for ((index = 14; index < ${#sorted[@]}; index++)); do
    rm -f -- "${sorted[$index]#*$'\t'}"
  done
}

backup_database() {
  local source="$1" directory="$2" name="$3" origin="$4" target tmp_plain tmp_enc escaped
  if [[ ! -f "$source" ]]; then
    skipped=$((skipped+1))
    return 0
  fi
  discovered=$((discovered+1))
  harden_db_files "$source"
  mkdir -p "$directory"
  chmod 700 "$directory" 2>/dev/null || true
  tmp_plain="$directory/.$name-$stamp.plain.tmp"
  tmp_files+=("$tmp_plain")
  escaped="${tmp_plain//\'/\'\'}"
  sqlite3 -readonly -cmd '.timeout 5000' "$source" "VACUUM INTO '$escaped'"
  chmod 600 "$tmp_plain"

  if [[ "${AIW_ALLOW_PLAINTEXT_BACKUP:-false}" == "true" ]]; then
    target="$directory/$name-$stamp.db"
    node --import=tsx scripts/backup-crypto.ts stamp "$tmp_plain" "$origin"
    mv -- "$tmp_plain" "$target"
  else
    tmp_enc="$directory/.$name-$stamp.enc.tmp"
    target="$directory/$name-$stamp.db.enc"
    tmp_files+=("$tmp_enc")
    node --env-file-if-exists="$repo_root/.env.local" --import=tsx scripts/backup-crypto.ts encrypt "$tmp_plain" "$tmp_enc" "$origin"
    chmod 600 "$tmp_enc"
    mv -- "$tmp_enc" "$target"
    rm -f -- "$tmp_plain"
  fi

  printf '%s\n' "$origin" >> "$inventory"
  completed=$((completed+1))
  prune_backups "$directory" "$name"
  echo "backup created: $target"
}

backup_database "$data_dir/workbench.db" "$backup_dir" workbench workspace:1
backup_database "$data_dir/identity.db" "$backup_dir" identity identity
for database in "$data_dir"/workspaces/*/workbench.db; do
  [[ -f "$database" ]] || continue
  directory="${database%/*}"
  id="${directory##*/}"
  [[ "$id" =~ ^[1-9][0-9]*$ && "$id" != 1 ]] || { echo "invalid workspace directory: $id" >&2; exit 1; }
  backup_database "$database" "$backup_dir/workspaces/$id" workbench "workspace:$id"
done

if ((completed == 0)); then
  echo "backup failed: no databases found in $data_dir" >&2
  exit 1
fi
if [[ -f "$manifest" ]]; then
  while IFS= read -r prior; do
    if ! grep -Fxq -- "$prior" "$inventory"; then
      echo "warning: missing database since previous backup: $prior" >&2
    fi
  done < "$manifest"
fi
mv -f -- "$inventory" "$manifest"
