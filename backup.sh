#!/bin/sh
set -eu

export LANG=C.UTF-8
export BW_NOINTERACTION=true

BW_SERVER="${BW_SERVER:-https://vault.bitwarden.com}"
WEBHOOK_URL="${WEBHOOK_URL:-}"
ENCRYPTION_KEY="${ENCRYPTION_KEY:-}"
SM_BASE_URL="${SM_BASE_URL:-}"
USE_SECRET_MANAGER="${USE_SECRET_MANAGER:-true}"
MAX_RETRIES="${MAX_RETRIES:-3}"
RETRY_DELAY="${RETRY_DELAY:-10}"

: "${BW_CLIENTID:?BW_CLIENTID non impostata}"
: "${BW_CLIENTSECRET:?BW_CLIENTSECRET non impostata}"

# Verifica credenziali in base alla modalita
if [ "$USE_SECRET_MANAGER" = "true" ] || [ "$USE_SECRET_MANAGER" = "1" ] || [ "$USE_SECRET_MANAGER" = "yes" ]; then
    : "${BWS_ACCESS_TOKEN:?BWS_ACCESS_TOKEN non impostata (o imposta USE_SECRET_MANAGER=false)}"
    : "${BW_SECRET_ID:?BW_SECRET_ID non impostata (o imposta USE_SECRET_MANAGER=false)}"

    if [ -n "$SM_BASE_URL" ]; then
        bws config server-base "$SM_BASE_URL"
    fi
else
    : "${BW_PASSWORD:?BW_PASSWORD non impostata (o attiva USE_SECRET_MANAGER=true)}"
fi

ERROR_LOG=$(mktemp /tmp/backup_error.XXXXXX)
exec 3>&2
exec 2>"$ERROR_LOG"

send_webhook() {
    status="$1"
    message="$2"
    if [ -n "$WEBHOOK_URL" ]; then
        body=$(jq -n \
            --arg status "$status" \
            --arg message "$message" \
            --arg date "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" \
            '{status: $status, message: $message, date: $date}')
        curl -sS --connect-timeout 10 --max-time 30 \
            -X POST "$WEBHOOK_URL" \
            -H "Content-Type: application/json" \
            -d "$body" 2>&3 || true
    fi
}

cleanup() {
    exit_code=$?
    if [ "$exit_code" -ne 0 ]; then
        if [ -s "$ERROR_LOG" ]; then
            echo "Dettagli errore (exit: ${exit_code}):" >&3
            cat "$ERROR_LOG" >&3
            printf '\n' >&3
        else
            echo "Errore sconosciuto (exit: ${exit_code})" >&3
        fi
        error_msg=$(tail -n 5 "$ERROR_LOG" 2>/dev/null | tr '\n' ' ' | sed 's/[[:space:]]\+/ /g; s/^ //; s/ $//' || true)
        if [ -n "$error_msg" ]; then
            send_webhook "error" "Backup fallito: ${error_msg} (exit: ${exit_code})"
        else
            send_webhook "error" "Backup fallito (exit: ${exit_code})"
        fi
    fi
    bw lock --nointeraction >/dev/null 2>&1 || true
    bw logout --nointeraction >/dev/null 2>&1 || true
    unset BW_PASSWORD BWS_SECRET_JSON BWS_ACCESS_TOKEN BW_SESSION 2>/dev/null || true
    rm -f "$ERROR_LOG"
}

trap cleanup EXIT

run_with_retry() {
    step_name="$1"
    shift
    attempt=1
    delay="$RETRY_DELAY"
    while :; do
        exec 2>"$ERROR_LOG"
        rc=0
        "$@" || rc=$?
        if [ "$rc" -eq 0 ]; then
            return 0
        fi
        if [ "$attempt" -ge "$MAX_RETRIES" ]; then
            echo "${step_name} fallito dopo ${attempt} tentativi (exit: ${rc})" >&3
            return "$rc"
        fi
        echo "${step_name} fallito (tentativo ${attempt}/${MAX_RETRIES}, exit: ${rc}):" >&3
        if [ -s "$ERROR_LOG" ]; then
            cat "$ERROR_LOG" >&3
            printf '\n' >&3
        fi
        echo "Nuovo tentativo tra ${delay}s..." >&3
        sleep "$delay"
        attempt=$((attempt + 1))
        delay=$((delay * 2))
    done
}

# Assicura stato pulito nel caso il container venga riavviato dopo un'uscita anomala
bw logout --nointeraction >/dev/null 2>&1 || true

echo ""
echo "Configurazione server..."
exec 2>"$ERROR_LOG"
bw config server "$BW_SERVER" --nointeraction

echo ""
echo "Login con API key..."
run_with_retry "Login con API key" bw login --apikey --nointeraction

if [ "$USE_SECRET_MANAGER" = "true" ] || [ "$USE_SECRET_MANAGER" = "1" ] || [ "$USE_SECRET_MANAGER" = "yes" ]; then
    echo ""
    echo "Recupero master password da Secret Manager..."
    BWS_SECRET_JSON=$(run_with_retry "Recupero secret da Secret Manager" bws secret get "$BW_SECRET_ID")
    exec 2>"$ERROR_LOG"
    BW_PASSWORD=$(printf '%s' "$BWS_SECRET_JSON" | jq -r '.value')
    unset BWS_SECRET_JSON
    if [ -z "$BW_PASSWORD" ] || [ "$BW_PASSWORD" = "null" ]; then
        echo "Errore: impossibile recuperare la master password da Secret Manager" >&2
        exit 1
    fi
else
    echo ""
    echo "Uso master password da variabile d'ambiente (Secret Manager disattivato)..."
fi

echo ""
echo "Sblocco vault..."
export BW_PASSWORD
BW_SESSION=$(run_with_retry "Sblocco vault" bw unlock --passwordenv BW_PASSWORD --raw --nointeraction)
unset BW_PASSWORD
export BW_SESSION

echo ""
echo "Sincronizzazione vault..."
run_with_retry "Sincronizzazione vault" bw sync --nointeraction

DATE=$(date +"%Y-%m-%d_%H-%M")
FILENAME="bitwarden_${DATE}"
OUTPUT_FILE="/backups/${FILENAME}.json"

echo ""
echo "Export vault..."
exec 2>"$ERROR_LOG"
bw export \
    --format json \
    --output "$OUTPUT_FILE" \
    --nointeraction

echo ""
echo "Backup completato: ${FILENAME}.json"

if [ -n "$ENCRYPTION_KEY" ]; then
    echo ""
    echo "Crittografia AES-256..."
    exec 2>"$ERROR_LOG"
    KEY_HASH=$(printf '%s' "$ENCRYPTION_KEY" | sha256sum | cut -d' ' -f1)
    openssl enc -aes-256-cbc -salt -pbkdf2 \
        -in "$OUTPUT_FILE" \
        -out "${OUTPUT_FILE}.enc" \
        -pass pass:"$KEY_HASH"
    openssl dgst -sha256 "${OUTPUT_FILE}.enc" > "${OUTPUT_FILE}.enc.sha256"
    rm -f "$OUTPUT_FILE"
    echo "Backup crittografato: ${FILENAME}.json.enc"
    ls -t /backups/*.json.enc 2>/dev/null | tail -n +31 | xargs -r rm -f || true
    ls -t /backups/*.json.enc.sha256 2>/dev/null | tail -n +31 | xargs -r rm -f || true
else
    echo ""
    echo "Backup non crittografato"
    ls -t /backups/*.json 2>/dev/null | tail -n +31 | xargs -r rm -f || true
fi

send_webhook "success" "Backup completato con successo!"
echo ""
echo "Fine"
