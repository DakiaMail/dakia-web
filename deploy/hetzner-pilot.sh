#!/usr/bin/env bash
set -euo pipefail

# Usage: bash deploy/hetzner-pilot.sh CONTEXT NAME PRIVATE_HTTPS_ORIGIN SSH_KEY [--apply]
# Omitting --apply only validates inputs and prints the plan.
if [[ $# -lt 4 || $# -gt 5 ]]; then sed -n '4,5p' "$0" >&2; exit 2; fi
context=$1 name=$2 origin=$3 key=$4 mode=${5:---plan}
[[ $mode == --plan || $mode == --apply ]] || { echo 'Use --apply to create a server.' >&2; exit 2; }
[[ $name =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || { echo 'Use a lowercase DNS label for NAME.' >&2; exit 2; }
[[ $origin =~ ^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$ && $origin != https://*.example.com ]] || { echo 'Supply a real private HTTPS origin, without a port, path or trailing slash.' >&2; exit 2; }
[[ -n $context && -n $key && $context != -* && $key != -* ]] || { echo 'Provide a Hetzner CLI context and project SSH key.' >&2; exit 2; }
location=${DAKIA_HETZNER_LOCATION:-fsn1}
type=${DAKIA_HETZNER_TYPE:-cpx12}
[[ $location =~ ^[a-z][a-z0-9-]+$ && $type =~ ^[a-z][a-z0-9-]+$ ]] || exit 2
printf '%s\n' "Context: $context" "Server: $name ($type, $location, Ubuntu 24.04)" "SSH key: $key" "Dakia origin: $origin (an authenticated proxy/VPN is still required)"
[[ $mode == --apply ]] || { echo 'Plan only; no server created. Check live prices before applying.'; exit 0; }
if [[ -n ${HCLOUD_TOKEN:-} ]]; then echo 'Unset HCLOUD_TOKEN so only the named context selects the project.' >&2; exit 2; fi
command -v hcloud >/dev/null && command -v jq >/dev/null || { echo 'Install hcloud and jq first.' >&2; exit 2; }
dir=$(cd "$(dirname "$0")" && pwd)
template="$dir/cloud-init-private-hetzner.yaml"
[[ -r $template ]] || { echo 'Missing cloud-init template.' >&2; exit 2; }
servers=$(hcloud --context "$context" server list -o json)
existing=$(jq -er --arg name "$name" 'if type == "array" then map(select(.name == $name)) | length else error("unexpected inventory format") end' <<< "$servers")
if [[ $existing != 0 ]]; then
  echo 'A server with this name already exists. Nothing changed; inspect it instead of creating another.'
  hcloud --context "$context" server describe "$name"
  exit 0
fi
hcloud --context "$context" ssh-key describe "$key" -o json >/dev/null
umask 077
rendered=$(mktemp)
trap 'rm -f -- "$rendered"' EXIT
sed "s|https://dakia-pilot.example.com|$origin|g" "$template" > "$rendered"
hcloud --context "$context" server create --name "$name" --type "$type" --location "$location" --image ubuntu-24.04 --ssh-key "$key" --user-data-from-file "$rendered"
echo 'Server ordered. Verify cloud-init and /healthz over SSH before setting up private HTTPS access.'
