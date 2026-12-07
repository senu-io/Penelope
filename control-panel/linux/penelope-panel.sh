#!/usr/bin/env bash
# penelope interactive linux control panel (v1.0.0-alpha.3)
# auto-detects pre-built release bundles vs source checkouts

set -u

APP_VERSION="v1.0.0-alpha.3"
POSTGRES_WAIT_SECONDS=90

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT=""
IS_RELEASE_BUNDLE=0

if [[ -x "${SCRIPT_DIR}/penelope-backend" && -f "${SCRIPT_DIR}/dist/index.html" ]]; then
  IS_RELEASE_BUNDLE=1
  APP_ROOT="${SCRIPT_DIR}"
elif [[ -f "${SCRIPT_DIR}/backend/Cargo.toml" && -f "${SCRIPT_DIR}/frontend/package.json" ]]; then
  APP_ROOT="${SCRIPT_DIR}"
elif [[ -f "${SCRIPT_DIR}/../../backend/Cargo.toml" && -f "${SCRIPT_DIR}/../../frontend/package.json" ]]; then
  APP_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
else
  APP_ROOT="${SCRIPT_DIR}"
fi

LOG_DIR="${APP_ROOT}/.penelope-panel-logs"
mkdir -p "${LOG_DIR}"
BACKEND_LOG="${LOG_DIR}/backend.log"
FRONTEND_LOG="${LOG_DIR}/frontend.log"

BACKEND_PID=""
FRONTEND_PID=""

RUN_MODE="dev"
if [[ "${IS_RELEASE_BUNDLE}" -eq 1 ]]; then
  RUN_MODE="release"
fi

OPT_MIGRATE="true"
OPT_BOOTSTRAP="true"
OPT_SEED="false"

# tideline ansi colors (fallback cleanly when stdout is not a tty)
if [[ -t 1 ]]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_TEAL=$'\033[36m'
  C_AMBER=$'\033[33m'
  C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'
  C_DIM=$'\033[90m'
else
  C_RESET=""
  C_BOLD=""
  C_TEAL=""
  C_AMBER=""
  C_RED=""
  C_GREEN=""
  C_DIM=""
fi

is_alive() {
  local pid="$1"
  [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null
}

stop_pid() {
  local pid="$1"
  local label="$2"
  if is_alive "${pid}"; then
    kill "${pid}" 2>/dev/null || true
    sleep 0.4
    if is_alive "${pid}"; then
      kill -9 "${pid}" 2>/dev/null || true
    fi
    echo "${C_TEAL}[info]${C_RESET} stopped ${label} (pid ${pid})"
  fi
}

cleanup_on_exit() {
  stop_pid "${BACKEND_PID}" "backend"
  stop_pid "${FRONTEND_PID}" "frontend"
}
trap cleanup_on_exit EXIT

rand_hex() {
  local bytes="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "${bytes}"
  else
    od -An -N "${bytes}" -tx1 /dev/urandom | tr -d ' \n'
  fi
}

check_postgres_status() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "missing"
    return
  fi
  local out
  if out="$(docker inspect -f '{{.State.Health.Status}}' penelope_postgres 2>&1)"; then
    case "${out}" in
      healthy) echo "healthy" ;;
      starting) echo "starting" ;;
      unhealthy) echo "unhealthy" ;;
      *) echo "stopped" ;;
    esac
  else
    if grep -qiE 'cannot connect|daemon running|permission denied' <<< "${out}"; then
      echo "offline"
    else
      echo "stopped"
    fi
  fi
}

http_probe() {
  local url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 1.5 "${url}" >/dev/null 2>&1
    return $?
  fi
  return 1
}

check_backend_status() {
  if http_probe "http://127.0.0.1:8080/api/v1/health/ready"; then
    echo "ready"
  elif http_probe "http://127.0.0.1:8080/api/v1/health/live"; then
    echo "live"
  elif is_alive "${BACKEND_PID}"; then
    echo "starting"
  else
    echo "stopped"
  fi
}

check_frontend_status() {
  if [[ "${RUN_MODE}" == "release" ]]; then
    local be
    be="$(check_backend_status)"
    if [[ "${be}" == "ready" || "${be}" == "live" ]]; then
      echo "spa"
    else
      echo "stopped"
    fi
    return
  fi
  if http_probe "http://localhost:5173/"; then
    echo "running"
  elif is_alive "${FRONTEND_PID}"; then
    echo "starting"
  else
    echo "stopped"
  fi
}

backup_env_file() {
  local target="$1"
  local stamp backup seq
  stamp="$(date +%Y%m%d_%H%M%S)"
  backup="${target}.bak.${stamp}"
  seq=1
  while [[ -e "${backup}" ]]; do
    backup="${target}.bak.${stamp}_${seq}"
    seq=$((seq + 1))
  done
  cp "${target}" "${backup}"
  chmod 600 "${backup}" 2>/dev/null || true
  echo "${backup}"
}

rotate_encryption_key() {
  local target="${APP_ROOT}/.env"
  if [[ ! -f "${target}" ]]; then
    echo "${C_RED}[error]${C_RESET} .env does not exist yet. run --init-env or option 5 first."
    return 1
  fi
  if grep -q 'CHANGE_ME_GENERATE_64_HEX_CHAR_KEY_WITH_OPENSSL_RAND_HEX_32' "${target}"; then
    echo "${C_RED}[error]${C_RESET} PENELOPE_ENCRYPTION_KEYS still contains a placeholder. initialize .env first."
    return 1
  fi

  local existing_keys
  existing_keys="$(grep -E '^PENELOPE_ENCRYPTION_KEYS=' "${target}" | tail -n 1 | cut -d '=' -f 2- | tr -d '\r')"
  if [[ -z "${existing_keys}" ]]; then
    echo "${C_RED}[error]${C_RESET} could not find PENELOPE_ENCRYPTION_KEYS in ${target}."
    return 1
  fi

  local max_id=0 entry id
  IFS=',' read -r -a entries <<< "${existing_keys}"
  for entry in "${entries[@]}"; do
    id="${entry%%:*}"
    if [[ ! "${id}" =~ ^[0-9]+$ || "${id}" -le 0 ]]; then
      echo "${C_RED}[error]${C_RESET} invalid key entry in PENELOPE_ENCRYPTION_KEYS: ${entry}"
      return 1
    fi
    if (( id > max_id )); then
      max_id="${id}"
    fi
  done

  local next_id=$((max_id + 1))
  local next_key
  next_key="$(rand_hex 32)"
  local backup
  backup="$(backup_env_file "${target}")"

  local tmp="${target}.tmp.$$"
  local saw_active=0
  local line
  while IFS= read -r line || [[ -n "${line}" ]]; do
    line="${line%$'\r'}"
    if [[ "${line}" == PENELOPE_ENCRYPTION_KEYS=* ]]; then
      printf 'PENELOPE_ENCRYPTION_KEYS=%s,%s:%s\n' "${existing_keys}" "${next_id}" "${next_key}" >> "${tmp}"
    elif [[ "${line}" == PENELOPE_ACTIVE_KEY_ID=* ]]; then
      printf 'PENELOPE_ACTIVE_KEY_ID=%s\n' "${next_id}" >> "${tmp}"
      saw_active=1
    else
      printf '%s\n' "${line}" >> "${tmp}"
    fi
  done < "${target}"

  if [[ "${saw_active}" -eq 0 ]]; then
    printf 'PENELOPE_ACTIVE_KEY_ID=%s\n' "${next_id}" >> "${tmp}"
  fi

  chmod 600 "${tmp}" 2>/dev/null || true
  mv "${tmp}" "${target}"

  echo "${C_GREEN}[ok]${C_RESET} rotated encryption key to PENELOPE_ACTIVE_KEY_ID=${next_id} (previous keys preserved)."
  echo "     backup saved to: $(basename "${backup}")"
  echo "     restart penelope-backend to activate the new key."
}

init_env_file() {
  local non_interactive=0
  if [[ "${1:-}" == "--non-interactive" ]]; then
    non_interactive=1
  fi

  local sample="${APP_ROOT}/.sample_env.env"
  local target="${APP_ROOT}/.env"

  if [[ ! -f "${sample}" ]]; then
    echo "${C_RED}[error]${C_RESET} .sample_env.env not found in ${APP_ROOT}"
    return 1
  fi

  local src="${sample}"
  local backup=""
  if [[ -f "${target}" ]]; then
    if grep -q 'CHANGE_ME_' "${target}"; then
      if [[ "${non_interactive}" -eq 0 ]]; then
        read -r -p ".env exists with CHANGE_ME_ placeholders. Back up and fill remaining placeholders? [y/N]: " ans
        [[ "${ans}" =~ ^[Yy]$ ]] || return 0
      fi
      backup="$(backup_env_file "${target}")"
      src="${target}"
    else
      if [[ "${non_interactive}" -eq 1 ]]; then
        echo "${C_TEAL}[info]${C_RESET} .env is already configured; leaving existing secrets unchanged."
        return 0
      fi
      echo "${C_AMBER}[warn]${C_RESET} .env is already configured."
      echo "       changing postgres passwords in .env does not update existing roles in the data volume"
      echo "       (that requires coordinated ALTER ROLE statements; never use 'docker compose down -v' as a routine fix)."
      echo "       replacing PENELOPE_ENCRYPTION_KEYS without keeping old keys makes existing encrypted notes unreadable."
      echo ""
      echo "  r) Rotate AES-256-GCM encryption key safely (keeps old keys and DB passwords)"
      echo "  o) Full overwrite from .sample_env.env (creates backup first)"
      echo "  c) Cancel"
      read -r -p "Choose action [r/o/C]: " env_choice
      case "${env_choice}" in
        r|R)
          rotate_encryption_key
          return $?
          ;;
        o|O)
          read -r -p "Type OVERWRITE to confirm replacing .env from .sample_env.env: " confirm_word
          if [[ "${confirm_word}" != "OVERWRITE" ]]; then
            echo "${C_TEAL}[info]${C_RESET} cancelled; .env unchanged."
            return 0
          fi
          backup="$(backup_env_file "${target}")"
          src="${sample}"
          ;;
        *)
          echo "${C_TEAL}[info]${C_RESET} cancelled; .env unchanged."
          return 0
          ;;
      esac
    fi
  fi

  local pg_boot pg_owner pg_app sess_secret enc_key admin_pass
  pg_boot="$(rand_hex 16)"
  pg_owner="$(rand_hex 16)"
  pg_app="$(rand_hex 16)"
  sess_secret="$(rand_hex 32)"
  enc_key="$(rand_hex 32)"
  admin_pass="Pen-$(rand_hex 8)"

  local has_admin_placeholder=0
  if grep -q 'CHANGE_ME_MIN_12_CHAR_ADMIN_PASS' "${src}"; then
    has_admin_placeholder=1
  fi

  local tmp="${target}.tmp.$$"
  sed \
    -e "s|CHANGE_ME_BOOTSTRAP_PASSWORD|${pg_boot}|g" \
    -e "s|CHANGE_ME_OWNER_PASSWORD|${pg_owner}|g" \
    -e "s|CHANGE_ME_APP_PASSWORD|${pg_app}|g" \
    -e "s|CHANGE_ME_GENERATE_64_CHAR_SECRET_WITH_OPENSSL_RAND_HEX_32|${sess_secret}|g" \
    -e "s|CHANGE_ME_GENERATE_64_HEX_CHAR_KEY_WITH_OPENSSL_RAND_HEX_32|${enc_key}|g" \
    -e "s|CHANGE_ME_MIN_12_CHAR_ADMIN_PASS|${admin_pass}|g" \
    "${src}" > "${tmp}"

  if [[ "${IS_RELEASE_BUNDLE}" -eq 1 ]]; then
    sed \
      -e 's|^# FRONTEND_DIST_DIR=./dist|FRONTEND_DIST_DIR=./dist|' \
      -e 's|^RUN_MIGRATIONS_ON_STARTUP=false|RUN_MIGRATIONS_ON_STARTUP=true|' \
      -e 's|^BOOTSTRAP_INITIAL_ADMIN=false|BOOTSTRAP_INITIAL_ADMIN=true|' \
      "${tmp}" > "${tmp}.rel"
    mv "${tmp}.rel" "${tmp}"
  fi

  chmod 600 "${tmp}" 2>/dev/null || true
  mv "${tmp}" "${target}"

  echo "${C_GREEN}[ok]${C_RESET} generated ${target} with fresh 256-bit secrets."
  if [[ -n "${backup}" ]]; then
    echo "     previous .env backup:   $(basename "${backup}")"
  fi
  if [[ "${has_admin_placeholder}" -eq 1 ]]; then
    echo "     initial admin email:    admin@penelope.local"
    echo "     initial admin password: ${admin_pass}"
  fi
}

start_postgres() {
  local st
  st="$(check_postgres_status)"
  if [[ "${st}" == "healthy" ]]; then
    echo "${C_GREEN}[ok]${C_RESET} postgres container is already healthy."
    return 0
  fi
  if [[ "${st}" == "missing" || "${st}" == "offline" ]]; then
    echo "${C_RED}[error]${C_RESET} docker daemon is not available. start docker first."
    return 1
  fi

  echo "${C_TEAL}[info]${C_RESET} starting postgres (docker compose up -d)..."
  (cd "${APP_ROOT}" && docker compose up -d) || return 1

  echo -n "${C_TEAL}[info]${C_RESET} waiting for penelope_postgres health (up to ${POSTGRES_WAIT_SECONDS}s)"
  local i cur_st
  for i in $(seq 1 "${POSTGRES_WAIT_SECONDS}"); do
    cur_st="$(check_postgres_status)"
    if [[ "${cur_st}" == "healthy" ]]; then
      echo " ready (${i}s)."
      return 0
    fi
    if [[ "${cur_st}" == "unhealthy" ]]; then
      echo ""
      echo "${C_RED}[error]${C_RESET} penelope_postgres reported unhealthy."
      return 1
    fi
    if (( i % 5 == 0 )); then
      echo -n " (${i}s)"
    else
      echo -n "."
    fi
    sleep 1
  done
  echo ""
  echo "${C_RED}[error]${C_RESET} timed out after ${POSTGRES_WAIT_SECONDS}s waiting for postgres health check."
  return 1
}

reset_postgres_volume() {
  read -r -p "This runs 'docker compose down -v' and WIPES all local DB data. Continue? [y/N]: " ans
  [[ "${ans}" =~ ^[Yy]$ ]] || return 0
  stop_pid "${BACKEND_PID}" "backend"
  BACKEND_PID=""
  (cd "${APP_ROOT}" && docker compose down -v) || return 1
  start_postgres
}

start_backend() {
  if is_alive "${BACKEND_PID}"; then
    echo "${C_AMBER}[warn]${C_RESET} backend already running (pid ${BACKEND_PID})."
    return 0
  fi
  if [[ ! -f "${APP_ROOT}/.env" ]]; then
    echo "${C_RED}[error]${C_RESET} .env not found. run option 5 (Init .env) first."
    return 1
  fi

  : > "${BACKEND_LOG}"
  if [[ "${IS_RELEASE_BUNDLE}" -eq 1 ]]; then
    echo "${C_TEAL}[info]${C_RESET} starting ./penelope-backend (serving dist/ on http://127.0.0.1:8080)..."
    (
      cd "${APP_ROOT}" || exit 1
      RUN_MIGRATIONS_ON_STARTUP="${OPT_MIGRATE}" \
      BOOTSTRAP_INITIAL_ADMIN="${OPT_BOOTSTRAP}" \
      SEED_DEMO_DATA="${OPT_SEED}" \
      FRONTEND_DIST_DIR="${APP_ROOT}/dist" \
      FRONTEND_ORIGIN="http://127.0.0.1:8080,http://localhost:8080" \
      ./penelope-backend >> "${BACKEND_LOG}" 2>&1
    ) &
    BACKEND_PID=$!
    return 0
  fi

  if [[ "${RUN_MODE}" == "release" ]]; then
    if [[ ! -f "${APP_ROOT}/frontend/dist/index.html" ]]; then
      echo "${C_TEAL}[info]${C_RESET} building frontend/dist for release mode..."
      (cd "${APP_ROOT}/frontend" && npm run build) || return 1
    fi
    echo "${C_TEAL}[info]${C_RESET} starting cargo run --release (serving frontend/dist on http://127.0.0.1:8080)..."
    (
      cd "${APP_ROOT}/backend" || exit 1
      RUN_MIGRATIONS_ON_STARTUP="${OPT_MIGRATE}" \
      BOOTSTRAP_INITIAL_ADMIN="${OPT_BOOTSTRAP}" \
      SEED_DEMO_DATA="${OPT_SEED}" \
      FRONTEND_DIST_DIR="${APP_ROOT}/frontend/dist" \
      FRONTEND_ORIGIN="http://localhost:5173,http://127.0.0.1:8080,http://localhost:8080" \
      cargo run --release >> "${BACKEND_LOG}" 2>&1
    ) &
    BACKEND_PID=$!
  else
    echo "${C_TEAL}[info]${C_RESET} starting cargo run (dev api on http://127.0.0.1:8080)..."
    (
      cd "${APP_ROOT}/backend" || exit 1
      RUN_MIGRATIONS_ON_STARTUP="${OPT_MIGRATE}" \
      BOOTSTRAP_INITIAL_ADMIN="${OPT_BOOTSTRAP}" \
      SEED_DEMO_DATA="${OPT_SEED}" \
      cargo run >> "${BACKEND_LOG}" 2>&1
    ) &
    BACKEND_PID=$!
  fi
}

start_frontend() {
  if [[ "${RUN_MODE}" == "release" ]]; then
    return 0
  fi
  if is_alive "${FRONTEND_PID}"; then
    echo "${C_AMBER}[warn]${C_RESET} frontend already running (pid ${FRONTEND_PID})."
    return 0
  fi
  : > "${FRONTEND_LOG}"
  echo "${C_TEAL}[info]${C_RESET} starting vite dev server (http://localhost:5173)..."
  (
    cd "${APP_ROOT}/frontend" || exit 1
    npm run dev >> "${FRONTEND_LOG}" 2>&1
  ) &
  FRONTEND_PID=$!
}

start_all() {
  if [[ ! -f "${APP_ROOT}/.env" ]]; then
    read -r -p ".env not found. Generate .env with random cryptographic secrets now? [Y/n]: " ans
    if [[ ! "${ans}" =~ ^[Nn]$ ]]; then
      init_env_file || return 1
    else
      return 1
    fi
  fi
  start_postgres || return 1
  start_backend || return 1
  if [[ "${RUN_MODE}" == "dev" ]]; then
    start_frontend
  fi
  local url="http://127.0.0.1:8080"
  [[ "${RUN_MODE}" == "dev" ]] && url="http://localhost:5173"
  echo "${C_GREEN}[ok]${C_RESET} stack launched. open ${url} once ready (logs in ${LOG_DIR})."
}

stop_stack() {
  stop_pid "${BACKEND_PID}" "backend"
  BACKEND_PID=""
  stop_pid "${FRONTEND_PID}" "frontend"
  FRONTEND_PID=""
}

open_app() {
  local url="http://127.0.0.1:8080"
  [[ "${RUN_MODE}" == "dev" ]] && url="http://localhost:5173"
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "${url}" >/dev/null 2>&1 &
    echo "${C_TEAL}[info]${C_RESET} opened ${url}"
  else
    echo "${C_TEAL}[info]${C_RESET} open in browser: ${url}"
  fi
}

tail_log() {
  local file="$1"
  local label="$2"
  if [[ ! -f "${file}" ]]; then
    echo "${C_AMBER}[warn]${C_RESET} ${label} log does not exist yet."
    return 0
  fi
  echo "${C_TEAL}[info]${C_RESET} streaming ${label} log (press Ctrl+C to return to menu)..."
  trap 'echo ""; trap - INT' INT
  tail -n 40 -f "${file}" || true
  trap - INT
}

toggle_bool() {
  if [[ "$1" == "true" ]]; then echo "false"; else echo "true"; fi
}

run_repo_tests() {
  echo "${C_TEAL}[info]${C_RESET} running backend fmt, clippy, unit tests & frontend vitest..."
  (
    cd "${APP_ROOT}/backend" &&
    cargo fmt --all -- --check &&
    cargo clippy --all-targets --all-features -- -D warnings &&
    cargo test --lib --locked
  ) && (
    cd "${APP_ROOT}/frontend" &&
    npm audit --omit=dev &&
    npm run typecheck &&
    npm test
  )
}

pause_prompt() {
  echo ""
  read -r -p "Press Enter to continue..." _
}

print_banner() {
  local db_st be_st fe_st
  db_st="$(check_postgres_status)"
  be_st="$(check_backend_status)"
  fe_st="$(check_frontend_status)"

  clear 2>/dev/null || true
  echo "${C_BOLD}${C_TEAL}Penelope Control Panel ${APP_VERSION} (Linux)${C_RESET}"
  echo "${C_DIM}Root: ${APP_ROOT} | Layout: $( [[ ${IS_RELEASE_BUNDLE} -eq 1 ]] && echo 'Release Bundle' || echo 'Source Repo' )${C_RESET}"
  echo "----------------------------------------------------------------"
  printf "  Postgres: %-10s | Backend :8080: %-10s | UI: %-10s\n" "${db_st}" "${be_st}" "${fe_st}"
  printf "  Mode: %-8s | migrate=%-5s bootstrap=%-5s seed=%-5s\n" "${RUN_MODE}" "${OPT_MIGRATE}" "${OPT_BOOTSTRAP}" "${OPT_SEED}"
  echo "----------------------------------------------------------------"
  echo "  1) Start All (Postgres + Penelope)"
  echo "  2) Stop Managed Stack (keeps Postgres running)"
  echo "  3) Start / Stop / Reset PostgreSQL"
  echo "  4) Open App URL"
  echo "  5) Initialize .env (Safe Auto-Secrets)"
  echo "  k) Rotate AES-256-GCM Encryption Key (Safe)"
  echo "  6) Tail Server Log"
  if [[ "${IS_RELEASE_BUNDLE}" -eq 0 ]]; then
    echo "  7) Tail Frontend Log"
    echo "  8) Toggle Mode (dev <-> release)"
    echo "  9) Run Quick Test Suite (fmt, clippy, rust unit, vitest)"
  fi
  echo "  m) Toggle Auto-migrate   b) Toggle Bootstrap   s) Toggle Seed Demo"
  echo "  r) Refresh Status        q) Quit"
  echo ""
}

# non-interactive cli subcommands for scripted setup and ci smoke tests
if [[ $# -gt 0 ]]; then
  case "$1" in
    --init-env)
      init_env_file --non-interactive
      exit $?
      ;;
    --rotate-key)
      rotate_encryption_key
      exit $?
      ;;
    --start-postgres)
      start_postgres
      exit $?
      ;;
    --check)
      echo "version=${APP_VERSION} root=${APP_ROOT} release_bundle=${IS_RELEASE_BUNDLE}"
      exit 0
      ;;
    --help|-h)
      echo "Usage: $0 [--init-env | --rotate-key | --start-postgres | --check]"
      exit 0
      ;;
    *)
      echo "${C_RED}[error]${C_RESET} unknown option: $1"
      exit 2
      ;;
  esac
fi

while true; do
  print_banner
  read -r -p "Select action: " choice
  case "${choice}" in
    1) start_all; pause_prompt ;;
    2) stop_stack; pause_prompt ;;
    3)
      echo "  a) Start Postgres   b) Stop Postgres   c) Reset DB Volume (WIPE)"
      read -r -p "  Postgres action: " pg_choice
      case "${pg_choice}" in
        a|A) start_postgres ;;
        b|B) (cd "${APP_ROOT}" && docker compose stop) ;;
        c|C) reset_postgres_volume ;;
      esac
      pause_prompt
      ;;
    4) open_app; pause_prompt ;;
    5) init_env_file; pause_prompt ;;
    k|K) rotate_encryption_key; pause_prompt ;;
    6) tail_log "${BACKEND_LOG}" "server" ;;
    7)
      if [[ "${IS_RELEASE_BUNDLE}" -eq 0 ]]; then
        tail_log "${FRONTEND_LOG}" "frontend"
      fi
      ;;
    8)
      if [[ "${IS_RELEASE_BUNDLE}" -eq 0 ]]; then
        if [[ "${RUN_MODE}" == "dev" ]]; then RUN_MODE="release"; else RUN_MODE="dev"; fi
      fi
      ;;
    9)
      if [[ "${IS_RELEASE_BUNDLE}" -eq 0 ]]; then
        run_repo_tests
        pause_prompt
      fi
      ;;
    m|M) OPT_MIGRATE="$(toggle_bool "${OPT_MIGRATE}")" ;;
    b|B) OPT_BOOTSTRAP="$(toggle_bool "${OPT_BOOTSTRAP}")" ;;
    s|S) OPT_SEED="$(toggle_bool "${OPT_SEED}")" ;;
    r|R|"") ;;
    q|Q) break ;;
    *) echo "${C_AMBER}Unknown option.${C_RESET}"; sleep 0.6 ;;
  esac
done
