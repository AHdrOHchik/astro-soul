#!/usr/bin/env bash
# Б-10: страж деструктивных миграций. Rollback деплоя НЕ откатывает миграции
# (см. docs/DEPLOY.md, «Что можно и что нельзя в миграциях»), поэтому
# DROP COLUMN/TABLE требуют явной метки PR `migrations-destructive`.
# Использование: check-migrations-safe.sh <файл.sql> [файл.sql ...]
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "Использование: $0 <файл.sql> [файл.sql ...]" >&2
  exit 1
fi

pat='drop[[:space:]]+(column|table)'
fail=0
for f in "$@"; do
  [[ -f "$f" ]] || continue
  if hits="$(grep -Ein "$pat" "$f" || true)" && [[ -n "$hits" ]]; then
    echo "FAIL: $f содержит деструктивную DDL (DROP COLUMN/TABLE):" >&2
    echo "$hits" | sed 's/^/  /' >&2
    fail=1
  fi
done

if [[ "$fail" -ne 0 ]]; then
  echo "Откат деплоя не отменяет миграции: такие изменения необратимы без бэкапа." >&2
  echo "Если DROP действительно нужен — PR с меткой 'migrations-destructive' (с разрешения владельца)." >&2
  exit 1
fi
echo "OK: деструктивных DROP COLUMN/TABLE не найдено ($# файл(ов))"
