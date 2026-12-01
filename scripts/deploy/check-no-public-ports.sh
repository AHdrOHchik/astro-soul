#!/usr/bin/env bash
# Страж Б-0: итоговый `docker compose config` не должен публиковать порты
# postgres/redis наружу. Допустим только loopback (127.0.0.1, ::1) — для
# локальной разработки; в проде prod-overlay делает `ports: !reset []`.
#
# Это уже случившийся инцидент: база была открыта из интернета и удалена.
# Пока публикация жила в compose-файлах, любая пересборка открывала базу
# заново — поэтому проверка обязана ломать сборку, а не быть рекомендацией.
#
# Вход: вывод `docker compose config` — файл аргументом или stdin.
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml config \
#     | scripts/deploy/check-no-public-ports.sh
#
# Выход: 0 — чисто; 1 — есть published-порты кроме loopback (список в stdout).
set -euo pipefail

input="${1:-/dev/stdin}"

report="$(awk '
  function unquote(v) {
    gsub(/^[[:space:]]+|[[:space:]]+$/, "", v)
    if (v ~ /^".*"$/ || v ~ /^'"'"'.*'"'"'$/) v = substr(v, 2, length(v) - 2)
    return v
  }
  function failport(msg) {
    printf "FAIL: %s: %s\n", service, msg
    failed = 1
  }
  # Проверяем только postgres/redis: публикация web/nginx — норма, Б-0 про БД.
  function watched() { return (service == "postgres" || service == "redis") }
  # long syntax: published задан, host_ip обязан быть loopback (пусто = 0.0.0.0)
  function checkport() {
    if (!watched() || published == "") return
    if (hostip == "" || hostip == "0.0.0.0")
      failport("published " published " на " (hostip == "" ? "0.0.0.0 (host_ip не задан)" : hostip) " — наружу")
    else if (hostip != "127.0.0.1" && hostip != "::1")
      failport("published " published " на " hostip " — не loopback")
  }
  # короткий синтаксис: "container" | "host:container" | "ip:host:container"
  function shortcheck(v,   n, a) {
    if (!watched()) return
    n = split(v, a, ":")
    if (n == 1) return
    if (n == 2) { failport("published " a[1] " на 0.0.0.0 (host_ip не задан) — наружу"); return }
    if (n == 3) {
      if (a[1] != "127.0.0.1" && a[1] != "::1") failport("published " a[2] " на " a[1] " — не loopback")
      return
    }
    failport("не разобрана запись порта: " v)
  }

  BEGIN { service = ""; in_services = 0; in_ports = 0; failed = 0; published = ""; hostip = "" }

  /^[A-Za-z_][A-Za-z0-9_-]*:[[:space:]]*$/ {
    if (in_ports) { checkport(); in_ports = 0 }
    in_services = ($0 == "services:")
    next
  }
  !in_services { next }

  /^  [A-Za-z0-9._-]+:[[:space:]]*$/ {
    if (in_ports) { checkport(); in_ports = 0 }
    service = substr($0, 3); sub(/:[[:space:]]*$/, "", service)
    next
  }

  /^    ports:[[:space:]]*$/ {
    if (in_ports) checkport()
    in_ports = 1; published = ""; hostip = ""
    next
  }
  in_ports && /^    [A-Za-z_]/ { checkport(); in_ports = 0; next }
  in_ports && !/^ / { checkport(); in_ports = 0; next }

  in_ports {
    line = $0
    if (line ~ /^      - /) {
      checkport(); published = ""; hostip = ""
      sub(/^      - /, "", line)
      line = unquote(line)
      if (line ~ /^[a-z_]+:/) next        # long syntax: первый ключ на этой же строке
      shortcheck(line)                   # иначе — короткий синтаксис
      next
    }
    if (line ~ /published:/) { v = line; sub(/.*published:[[:space:]]*/, "", v); published = unquote(v) }
    if (line ~ /host_ip:/)   { v = line; sub(/.*host_ip:[[:space:]]*/, "", v);   hostip = unquote(v) }
  }

  END {
    if (in_ports) checkport()
    if (!failed) printf "OK: postgres/redis не публикуют порты наружу (loopback допустим)\n"
    exit failed ? 1 : 0
  }
' "$input")" || status=$?
status="${status:-0}"

printf '%s\n' "$report"
exit "$status"
