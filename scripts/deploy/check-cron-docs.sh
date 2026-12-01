#!/usr/bin/env bash
# Б-6: страж совместимости документации крона и кода.
# Список джобов в infra/cron.md обязан совпадать с JOB_NAMES в
# apps/api/src/modules/ops/jobs.service.ts (источник истины — код).
# Использование: check-cron-docs.sh [jobs.service.ts] [cron.md]
set -euo pipefail

jobs_ts="${1:-apps/api/src/modules/ops/jobs.service.ts}"
cron_md="${2:-infra/cron.md}"

[[ -f "$jobs_ts" ]] || { echo "FAIL: нет $jobs_ts" >&2; exit 1; }
[[ -f "$cron_md" ]] || { echo "FAIL: нет $cron_md" >&2; exit 1; }

# Имена из кода: строки 'name', внутри блока export const JOB_NAMES = [...];
mapfile -t code_jobs < <(
  awk '
    /^export const JOB_NAMES/ { inblock = 1; next }
    inblock && /\];/ { inblock = 0 }
    inblock {
      while (match($0, /'"'"'[a-z0-9_]+'"'"'/)) {
        print substr($0, RSTART + 1, RLENGTH - 2)
        $0 = substr($0, RSTART + RLENGTH)
      }
    }
  ' "$jobs_ts" | sort -u
)

# Имена из таблицы cron.md: первая колонка строк таблицы, `name` в backticks.
mapfile -t doc_jobs < <(
  awk -F'|' '
    /^\| `/ {
      gsub(/[`[:space:]]/, "", $2)
      if ($2 != "") print $2
    }
  ' "$cron_md" | sort -u
)

fail=0
if [[ "${#code_jobs[@]}" -eq 0 ]]; then
  echo "FAIL: не удалось вытащить JOB_NAMES из $jobs_ts (парсер сломан?)" >&2
  fail=1
fi
if [[ "${#doc_jobs[@]}" -eq 0 ]]; then
  echo "FAIL: не удалось вытащить таблицу джобов из $cron_md (парсер сломан?)" >&2
  fail=1
fi

for job in "${code_jobs[@]}"; do
  if ! grep -Fxq "$job" <<< "$(printf '%s\n' "${doc_jobs[@]}")"; then
    echo "FAIL: джоб '$job' есть в JOB_NAMES (код), но отсутствует в '$cron_md'" >&2
    fail=1
  fi
done
for job in "${doc_jobs[@]}"; do
  if ! grep -Fxq "$job" <<< "$(printf '%s\n' "${code_jobs[@]}")"; then
    echo "FAIL: джоб '$job' описан в $cron_md, но отсутствует в JOB_NAMES (код)" >&2
    fail=1
  fi
done

if [[ "$fail" -ne 0 ]]; then
  echo "Код (${#code_jobs[@]}): ${code_jobs[*]:-}" >&2
  echo "Документация (${#doc_jobs[@]}): ${doc_jobs[*]:-}" >&2
  exit 1
fi
echo "OK: cron.md и JOB_NAMES совпадают (${#code_jobs[@]} джобов)"
