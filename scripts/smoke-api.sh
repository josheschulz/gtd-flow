#!/usr/bin/env bash
# Smoke-test the GTD Flow API against a running Obsidian with Local REST API.
#
#   OBSIDIAN_API_KEY=... scripts/smoke-api.sh [--write]
#
# Read-only unless --write is given. With --write it creates two scratch project
# notes, runs every write operation on them, and deletes them. It never touches
# another note. They go in GTD_PROJECTS_FOLDER if set, otherwise next to the first
# project the API lists. That must be inside GTD Flow's "Projects folder" setting.
#
# OBSIDIAN_API_URL defaults to the insecure HTTP server (http://127.0.0.1:27123).
# For the HTTPS server use https://127.0.0.1:27124 (the self-signed certificate is
# accepted). Needs curl and jq.
set -uo pipefail

WRITE=0
case "${1:-}" in
  "") ;;
  --write) WRITE=1 ;;
  *) echo "usage: $0 [--write]" >&2; exit 2 ;;
esac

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
  bad "no gtd_* tools listed (is gtd-flow enabled with 'Expose GTD Flow read API' on?)"
else
  ok "tools: $(echo $TOOLS | tr '\n' ' ')"
  WRITERS="gtd_capture_task gtd_mark_reviewed gtd_move_task gtd_set_project_status gtd_set_task_state gtd_update_task"
  NOTRO=$(mcp tools/list '{}' | jq -r '.result.tools[] | select(.name|startswith("gtd_")) | select(.annotations.readOnlyHint != true) | .name' | sort | xargs)
  if [ -z "$NOTRO" ]; then ok "all gtd_* tools are readOnlyHint (write API off)"
  elif [ "$NOTRO" = "$WRITERS" ]; then ok "write API on: only the six write tools aren't readOnlyHint"
  else bad "unexpected tools without readOnlyHint: $NOTRO"; fi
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

# --- writes -------------------------------------------------------------------

# send METHOD ROUTE JSON: sets STATUS/BODY
send() {
  local out
  out=$("${CURL[@]}" -w $'\n%{http_code}' -X "$1" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d "$3" "$URL$2")
  STATUS="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
}
# expect LABEL STATUS [JQ-TEST]: checks the last response
expect() {
  if [ "$STATUS" = "$2" ] && { [ -z "${3:-}" ] || echo "$BODY" | jq -e "$3" >/dev/null 2>&1; }; then ok "$1"
  else bad "$1 → $STATUS $BODY"; fi
}
vault_url() { echo "$URL/vault/$(jq -rn --arg p "$1" '$p | split("/") | map(@uri) | join("/")')"; }
# a note is only ever created by this run, and only such notes are deleted
CREATED=()
cleanup() {
  local p
  for p in ${CREATED[@]+"${CREATED[@]}"}; do
    "${CURL[@]}" -o /dev/null -X DELETE -H "Authorization: Bearer $KEY" "$(vault_url "$p")"
  done
  CREATED=()
}
scratch() {
  local code
  code=$("${CURL[@]}" -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $KEY" "$(vault_url "$1")")
  [ "$code" = 404 ] || { bad "scratch note $1 already exists or can't be checked ($code)"; return 1; }
  CREATED+=("$1")
  code=$(printf '%s' "$2" | "${CURL[@]}" -o /dev/null -w '%{http_code}' -X PUT -H "Authorization: Bearer $KEY" -H "Content-Type: text/markdown" --data-binary @- "$(vault_url "$1")")
  [ "${code:0:1}" = 2 ] || { bad "couldn't create $1 ($code)"; return 1; }
}

run_writes() {
  local run="$$-$(date +%s)" due=2099-01-08 a b id
  local folder="${GTD_PROJECTS_FOLDER:-}"
  if [ -z "$folder" ] && [[ "$FIRST_PROJECT" == */* ]]; then folder="${FIRST_PROJECT%/*}"; fi
  if [ -z "$folder" ]; then
    bad "no active project to take the projects folder from: set GTD_PROJECTS_FOLDER"
    return
  fi
  echo "  scratch notes go in $folder/"
  a="$folder/GTD smoke $run A.md"
  b="$folder/GTD smoke $run B.md"
  trap cleanup EXIT
  trap 'exit 130' INT TERM
  scratch "$a" "$(printf -- '---\ntype: project\nreview-interval: 1w\n---\n- [ ] Smoke repeat 🔁 every week 📅 2099-01-01\n- [ ] Smoke second\n')" || return
  scratch "$b" "$(printf -- '---\ntype: project\n---\n- [ ] Smoke other\n')" || return

  local i q
  q="/gtd/project/?project=$(jq -rn --arg p "$b" '$p|@uri')"
  for i in 1 2 3 4 5 6 7 8 9 10; do get "$q"; [ "$STATUS" = 200 ] && break; sleep 0.5; done
  expect "scratch projects are indexed" 200
  if [ "$STATUS" != 200 ]; then
    echo "     is $folder inside GTD Flow's \"Projects folder\"? If not, set GTD_PROJECTS_FOLDER"
    return
  fi

  send POST /gtd/tasks/ "$(jq -nc --arg p "$a" --arg d "$due" '{text:"Smoke captured", project:$p, due:$d}')"
  expect "capture into a project" 200 '.indexed and .task.due == "2099-01-08"'
  id=$(echo "$BODY" | jq -r '.task.id')
  send PATCH /gtd/task/ "$(jq -nc --arg t "$id" '{task:$t, expectText:"Smoke captured", due:null, flagged:true}')"
  expect "update it" 200 '.task.due == null and .task.flagged'
  send PATCH /gtd/task/ "$(jq -nc --arg t "$id" '{task:$t, expectText:"Something else", due:null}')"
  expect "stale expectText → 409 with the current text" 409 '.current == "Smoke captured"'
  send POST /gtd/task/state/ "$(jq -nc --arg t "$a:4" '{task:$t, expectText:"Smoke repeat", state:"done"}')"
  expect "complete a repeating task" 200 '.task.status == "done" and .created.due == "2099-01-08"'
  send POST /gtd/task/state/ "$(jq -nc --arg t "$id" '{task:$t, expectText:"Smoke captured", state:"in-progress"}')"
  expect "an id from before the lines shifted still works" 200 '.relocatedFrom != null and .task.status == "in-progress"'
  send POST /gtd/tasks/ "$(jq -nc --arg t "$a:5" '{text:"Smoke child", parent:$t, parentText:"Smoke second"}')"
  expect "capture a subtask" 200 '.task.indent > 0'
  send POST /gtd/task/move/ "$(jq -nc --arg t "$b:3" --arg p "$a" '{task:$t, expectText:"Smoke other", toProject:$p, leaveLink:true}')"
  expect "move between projects" 200 '.task.text == "Smoke other" and .task.blockId != null'
  send POST /gtd/project/review/ "$(jq -nc --arg p "$a" '{project:$p}')"
  expect "mark reviewed" 200 '.project.dueForReview == false and .project.lastReviewed != null'
  send POST /gtd/project/status/ "$(jq -nc --arg p "$b" '{project:$p, status:"on-hold"}')"
  expect "set project status" 200 '.project.status == "on-hold"'
  get "/gtd/project/?project=$(jq -rn --arg p "$a" '$p|@uri')"
  expect "the read API sees it all" 200 '[.tasks[].text] | contains(["Smoke child","Smoke captured","Smoke other"])'
}

if [ "$WRITE" = 1 ]; then
  echo "Writes"
  if echo "$TOOLS" | grep -qx gtd_capture_task; then
    run_writes
    cleanup
  else
    # an invalid call, so nothing could be written even if the route were there
    send POST /gtd/tasks/ '{}'
    expect "write API off: POST /gtd/tasks/ → 404" 404
    bad "write API disabled: turn on 'Allow GTD Flow write API' in GTD Flow's settings to test writes"
  fi
fi

echo
echo "Passed: $pass  Failed: $fail"
[ "$fail" -eq 0 ]
