#!/usr/bin/env bash
# Smoke-test the GTD Flow API against a running Obsidian with Local REST API.
#
#   OBSIDIAN_API_KEY=... scripts/smoke-api.sh
#
# OBSIDIAN_API_URL defaults to the insecure HTTP server (http://127.0.0.1:27123).
# For the HTTPS server use https://127.0.0.1:27124 (the self-signed certificate is
# accepted). Needs curl and jq. Read-only: it never writes to the vault.
set -uo pipefail

URL="${OBSIDIAN_API_URL:-http://127.0.0.1:27123}"
KEY="${OBSIDIAN_API_KEY:?set OBSIDIAN_API_KEY}"
MCP_VERSION="2026-07-28"
CURL=(curl -sk -m 20)
pass=0
fail=0
ok() { echo "  ✅ $*"; pass=$((pass + 1)); }
bad() { echo "  ❌ $*"; fail=$((fail + 1)); }

# GET a route; prints "<status> <body>" into globals STATUS/BODY
get() {
  local out
  out=$("${CURL[@]}" -w $'\n%{http_code}' -H "Authorization: Bearer $KEY" "$URL$1")
  STATUS="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
}

# one sessionless MCP request; prints the JSON-RPC response
mcp() {
  local method=$1 params=$2 name=${3:-}
  local hdr=()
  [ -n "$name" ] && hdr=(-H "Mcp-Name: $name")
  "${CURL[@]}" -X POST "$URL/mcp/" \
    -H "Authorization: Bearer $KEY" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    -H "MCP-Protocol-Version: $MCP_VERSION" \
    -H "Mcp-Method: $method" ${hdr[@]+"${hdr[@]}"} \
    -d "$(jq -nc --arg m "$method" --argjson p "$params" --arg v "$MCP_VERSION" \
      '{jsonrpc:"2.0", id:1, method:$m, params:($p + {_meta:{"io.modelcontextprotocol/protocolVersion":$v,
        "io.modelcontextprotocol/clientInfo":{name:"gtd-smoke",version:"1.0.0"},
        "io.modelcontextprotocol/clientCapabilities":{}}})}')"
}

# route | MCP tool | query string | MCP arguments (JSON)
CASES=(
  "/gtd/projects/|gtd_list_projects||{}"
  "/gtd/projects/|gtd_list_projects|status=all|{\"status\":\"all\"}"
  "/gtd/tasks/|gtd_query_tasks|dueWithin=7|{\"dueWithin\":7}"
  "/gtd/tasks/|gtd_query_tasks|overdue=true|{\"overdue\":true}"
  "/gtd/next-actions/|gtd_next_actions||{}"
  "/gtd/forecast/|gtd_forecast|days=7|{\"days\":7}"
)
# optional views (Phase 4), checked when the server lists them
OPTIONAL_CASES=(
  "/gtd/review/|gtd_review||{}"
  "/gtd/inbox/|gtd_inbox||{}"
  "/gtd/perspectives/|gtd_list_perspectives||{}"
  "/gtd/done/|gtd_done|range=this-week|{\"range\":\"this-week\"}"
)

echo "GTD Flow API smoke test against $URL"

echo "MCP tools/list"
TOOLS=$(mcp tools/list '{}' | jq -r '.result.tools[]?.name' | grep '^gtd_' | sort)
if [ -z "$TOOLS" ]; then
  bad "no gtd_* tools listed (is gtd-flow enabled with 'Expose GTD Flow API' on?)"
else
  ok "tools: $(echo $TOOLS | tr '\n' ' ')"
  RO=$(mcp tools/list '{}' | jq '[.result.tools[] | select(.name|startswith("gtd_")) | .annotations.readOnlyHint] | all')
  [ "$RO" = "true" ] && ok "all gtd_* tools are readOnlyHint" || bad "some gtd_* tools are not read-only"
  NOSCHEMA=$(mcp tools/list '{}' | jq -r '.result.tools[] | select(.name|startswith("gtd_")) | select(.outputSchema == null) | .name')
  [ -z "$NOSCHEMA" ] && ok "all gtd_* tools publish an outputSchema" || bad "missing outputSchema: $NOSCHEMA"
fi

for c in "${OPTIONAL_CASES[@]}"; do
  tool=$(echo "$c" | cut -d'|' -f2)
  echo "$TOOLS" | grep -qx "$tool" && CASES+=("$c")
done

# a project to fetch: the first active one, if any
get "/gtd/projects/"
FIRST_PROJECT=$(echo "$BODY" | jq -r '.projects[0].path // empty' 2>/dev/null)
if [ -n "$FIRST_PROJECT" ]; then
  enc=$(jq -rn --arg p "$FIRST_PROJECT" '$p|@uri')
  CASES+=("/gtd/project/|gtd_get_project|project=$enc|$(jq -nc --arg p "$FIRST_PROJECT" '{project:$p}')")
fi

echo "REST routes and REST == MCP parity"
for c in "${CASES[@]}"; do
  IFS='|' read -r route tool qs args <<<"$c"
  get "$route${qs:+?$qs}"
  if [ "$STATUS" != 200 ] || ! echo "$BODY" | jq -e . >/dev/null 2>&1; then
    bad "GET $route${qs:+?$qs} → $STATUS"
    continue
  fi
  rest=$(echo "$BODY" | jq -S .)
  res=$(mcp tools/call "$(jq -nc --arg n "$tool" --argjson a "$args" '{name:$n, arguments:$a}')" "$tool")
  mcpjson=$(echo "$res" | jq -S '.result.structuredContent')
  if [ "$(echo "$res" | jq '.result.isError // false')" = "true" ] || [ "$mcpjson" = "null" ]; then
    bad "$tool $args → MCP error: $(echo "$res" | jq -c '.result.content // .error')"
  elif [ "$rest" = "$mcpjson" ]; then
    ok "GET $route${qs:+?$qs} 200, identical to $tool $args"
  else
    bad "$tool differs from GET $route${qs:+?$qs}"
    diff <(echo "$rest") <(echo "$mcpjson") | head -10
  fi
done

echo "Errors"
STATUS=$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$URL/gtd/tasks/")
[ "$STATUS" = 401 ] && ok "no API key → 401" || bad "no API key → $STATUS (expected 401)"
get "/gtd/forecast/?days=abc"
[ "$STATUS" = 400 ] && ok "days=abc → 400" || bad "days=abc → $STATUS (expected 400)"
get "/gtd/project/?project=__no_such_project__"
[ "$STATUS" = 404 ] && ok "unknown project → 404" || bad "unknown project → $STATUS (expected 404)"
res=$(mcp tools/call '{"name":"gtd_get_project","arguments":{"project":"__no_such_project__"}}' gtd_get_project)
[ "$(echo "$res" | jq '.result.isError')" = "true" ] && ok "unknown project over MCP → isError" || bad "unknown project over MCP: $(echo "$res" | jq -c .)"

echo "OpenAPI"
OPENAPI=$("${CURL[@]}" -H "Authorization: Bearer $KEY" "$URL/openapi.json")
n=$(echo "$OPENAPI" | jq '[.paths | to_entries[] | select(.key|startswith("/gtd/"))] | length' 2>/dev/null)
ext=$(echo "$OPENAPI" | jq -r '[.paths | to_entries[] | select(.key|startswith("/gtd/")) | .value["x-obsidian-extension"]] | unique | join(",")' 2>/dev/null)
[ "${n:-0}" -gt 0 ] && ok "$n /gtd/ paths in /openapi.json (x-obsidian-extension: $ext)" || bad "no /gtd/ paths in /openapi.json"

echo "State"
st=$("${CURL[@]}" -H "Authorization: Bearer $KEY" "$URL/" | jq -c '.state["gtd-flow"] // empty' 2>/dev/null)
[ -n "$st" ] && ok "GET / state[gtd-flow] = $st" || echo "  ⏭  no state[gtd-flow] (host extension API < 4, or state not published)"

echo
echo "Passed: $pass  Failed: $fail"
[ "$fail" -eq 0 ]
