#!/usr/bin/env bash
# Б-3а: репетируемая проверка восстановления из дампа. Закрывает давний зазор
# «проверка restore не проходила никогда» повторяемым скриптом.
#
# Сценарий: дамп источника (pg_dump -Fc) → пустая база restore_test →
# pg_restore → сверка счётчиков users/reports/schema_migrations с источником →
# API /health на восстановленной базе → очистка.
# exit 0 — только когда счётчики совпали и /health отвечает status=ok, db=ok.
#
# Запуск: scripts/deploy/restore-test.sh [--dev|--prod]
#   --prod — docker-compose.prod.yml (как на сервере; по умолчанию);
#   --dev  — только базовый compose.
# Ничего не пишет в .env и не трогает рабочие базы кроме создания/удаления
# restore_test.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/deploy/_common.sh
source "$SCRIPT_DIR/_common.sh"

RESTORE_DB="${RESTORE_TEST_DB:-restore_test}"
PROBE_CONTAINER="astro-soul-restore-test-api"
HEALTH_TRIES="${HEALTH_TRIES:-30}"
HEALTH_DELAY="${HEALTH_DELAY:-2}"

die() {
  echo "ОШИБКА restore-test: $*" >&2
  exit 1
}

for arg in "$@"; do
  case "$arg" in
    --prod) DEPLOY_ENV="prod" ;;
    --dev) DEPLOY_ENV="dev" ;;
    -h|--help)
      echo "Использование: $0 [--dev|--prod]"
      exit 0
      ;;
    *) die "неизвестный аргумент: $arg" ;;
  esac
done

require_docker
load_dotenv_if_present

pg_user="${POSTGRES_USER:-astro}"
pg_db="${POSTGRES_DB:-astro_soul}"
pg_pass="${POSTGRES_PASSWORD:-astro_local_only}"

cleanup() {
  docker rm -f "$PROBE_CONTAINER" >/dev/null 2>&1 || true
  run_compose exec -T postgres psql -U "$pg_user" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Поднимаем только postgres: рабочие сервисы не трогаем.
run_compose up -d --wait postgres

dump_file="$(mktemp "${TMPDIR:-/tmp}/restore-test.XXXXXX.dump")"
echo "Дамп источника ($pg_db) → $dump_file"
run_compose exec -T postgres pg_dump -U "$pg_user" -Fc -d "$pg_db" > "$dump_file"
[[ -s "$dump_file" ]] || die "дамп пустой — pg_dump не отработал"

echo "Создаю пустую базу $RESTORE_DB"
run_compose exec -T postgres psql -U "$pg_user" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\"" \
  -c "CREATE DATABASE \"$RESTORE_DB\"" >/dev/null

echo "Восстанавливаю из дампа (pg_restore --exit-on-error)"
run_compose exec -T postgres pg_restore -U "$pg_user" -d "$RESTORE_DB" \
  --no-owner --exit-on-error < "$dump_file"

echo "Сверка счётчиков (источник → restore_test):"
counter() {
  run_compose exec -T postgres psql -U "$pg_user" -d "$1" \
    -Atc "SELECT count(*) FROM $2" | tr -d '[:space:]'
}
counters_ok=1
for table in users reports schema_migrations; do
  src="$(counter "$pg_db" "$table")" || die "счётчик $table не читается из $pg_db"
  dst="$(counter "$RESTORE_DB" "$table")" || die "счётчик $table не читается из $RESTORE_DB"
  mark="OK"
  if [[ "$src" != "$dst" ]]; then
    mark="РАСХОЖДЕНИЕ"
    counters_ok=0
  fi
  printf '  %-18s %s → %s [%s]\n' "$table" "$src" "$dst" "$mark"
done

echo "API /health на восстановленной базе (одноразовый контейнер $PROBE_CONTAINER)"
# DOCKER_DATABASE_URL подставляется интерполяцией compose в DATABASE_URL api;
# передаётся переменной окружения команды, а не `run -e`.
DOCKER_DATABASE_URL="postgres://${pg_user}:${pg_pass}@postgres:5432/${RESTORE_DB}" \
  run_compose run -d --rm --name "$PROBE_CONTAINER" api >/dev/null

probe_js='const http=require("http");http.get("http://127.0.0.1:8080/api/v1/health",r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>{try{const j=JSON.parse(b);if(j.status==="ok"&&j.db==="ok"){console.log(b);process.exit(0)}console.error("health не ok: "+b);process.exit(1)}catch(e){console.error("не JSON: "+b);process.exit(1)}})}).on("error",e=>{console.error(e.message);process.exit(2)})'
health_ok=0
for ((i = 1; i <= HEALTH_TRIES; i++)); do
  if body="$(docker exec "$PROBE_CONTAINER" node -e "$probe_js" 2>/dev/null)"; then
    health_ok=1
    echo "  /health: $body"
    break
  fi
  sleep "$HEALTH_DELAY"
done
if [[ "$health_ok" -ne 1 ]]; then
  die "API не ответил db=ok на восстановленной базе за $((HEALTH_TRIES * HEALTH_DELAY))с"
fi

if [[ "$counters_ok" -ne 1 ]]; then
  die "счётчики восстановленной базы не совпали с источником — restore_test признан НЕ пройденным"
fi
echo "OK: restore_test пройден — счётчики совпали, /health отвечает db=ok"
