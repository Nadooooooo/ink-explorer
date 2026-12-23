#!/usr/bin/env bash
# Installs the Blockscout API key of this explorer, or removes it.
#
#   ops/set-blockscout-key.sh            asks for the key without showing it, tests it, installs it
#   ops/set-blockscout-key.sh < file     reads the key from standard input
#   ops/set-blockscout-key.sh --remove   removes the installed key
#
# A free key is created at https://dev.blockscout.com. Both API workers read the file again by
# themselves within about fifteen seconds: no restart is needed.
#
#   BLOCKSCOUT_API_KEY_FILE  where the key goes (default ~/.config/ink-explorer/blockscout-api-key)
#   INK_LOCAL_API            the local API to ask for its state (default http://127.0.0.1:4188)
#   BLOCKSCOUT_TEST_ORIGIN   tests only: a loopback address to use instead of api.blockscout.com
set +x -euo pipefail
umask 077

file=${BLOCKSCOUT_API_KEY_FILE:-$HOME/.config/ink-explorer/blockscout-api-key}
local_api=${INK_LOCAL_API:-http://127.0.0.1:4188}
origin=${BLOCKSCOUT_TEST_ORIGIN:-https://api.blockscout.com}
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ $origin == https://api.blockscout.com || $origin =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || fail "The key is only ever sent to api.blockscout.com."

# Prints what the running API says of its index, on both networks. Waits for it to see the change.
show_state() {
  local expected=$1 answer='' path name
  printf 'Waiting for the local API to read the change (up to 20 seconds)...\n'
  for _ in $(seq 1 20); do
    answer=$(curl -fsS -m 5 "$local_api/api/sources" 2>/dev/null) || answer=''
    [[ $answer == *"\"mode\":\"$expected\""* ]] && break
    sleep 1
  done
  [[ -n $answer ]] || { printf 'The local API at %s does not answer /api/sources. Set INK_LOCAL_API to its address and look again.\n' "$local_api"; return; }
  for path in /api/sources /testnet/api/sources; do
    [[ $path == /api/sources ]] && name=Mainnet || name=Sepolia
    printf '%s: ' "$name"
    curl -fsS -m 5 "$local_api$path" 2>/dev/null || printf 'no answer'
    printf '\n'
  done
  [[ $answer == *"\"mode\":\"$expected\""* ]] || printf 'The API has not seen the change yet, or it uses another key (BLOCKSCOUT_API_KEY in its environment, or another key file).\n'
  [[ $expected == keyed ]] && printf 'The state is "unknown" until the first page that needs the index asks it.\n'
  return 0
}

case ${1:-} in
  --remove)
    if [[ -e $file ]]; then rm -f -- "$file"; printf 'Key removed.\n'; else printf 'No key was installed.\n'; fi
    show_state instance
    exit 0 ;;
  '') ;;
  *) fail "Usage: $0 [--remove]    The key is never an argument: other users of the machine could read it." ;;
esac

key=''
if [[ -t 0 ]]; then
  read -rsp 'Blockscout API key (hidden while you paste it): ' key || true
  printf '\n'
else
  IFS= read -r key || true
fi
# Pasted keys often bring a space or a line end with them.
key="${key#"${key%%[![:space:]]*}"}"; key="${key%"${key##*[![:space:]]}"}"
[[ $key =~ ^proapi_[A-Za-z0-9_-]{8,200}$ ]] || fail 'This is not a Blockscout API key: it must look like proapi_... Nothing was changed.'

# One real call. The header goes through standard input, never through the arguments of a process or the URL.
status=$(printf 'header = "authorization: Bearer %s"\n' "$key" |
  curl -sS -m 20 --config - -o /dev/null -w '%{http_code}' -H 'accept: application/json' "$origin/57073/api/v2/stats") || fail 'api.blockscout.com could not be reached. Nothing was changed.'
case $status in
  200) printf 'The key works.\n' ;;
  401|403) fail "Blockscout refused this key (HTTP $status). Nothing was changed." ;;
  402) fail 'Blockscout says that the plan of this key does not cover this call (HTTP 402). Nothing was changed.' ;;
  429) fail 'Blockscout limits this key right now (HTTP 429): its credits may be used up until 00:00 UTC. Nothing was changed.' ;;
  *) fail "Unexpected answer from Blockscout (HTTP $status). Nothing was changed; try again later." ;;
esac

# Written beside its final place, then renamed: the API never reads half a key.
mkdir -p -- "$(dirname -- "$file")"
temporary=$(mktemp "$(dirname -- "$file")/.blockscout-api-key.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT
printf '%s\n' "$key" > "$temporary"
chmod 600 "$temporary"
mv -f -- "$temporary" "$file"
trap - EXIT
printf 'Key installed in %s (readable by you only).\n' "$file"
show_state keyed
