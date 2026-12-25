#!/bin/bash
# tools/reference/wcl.sh '{ graphql }' : asks the Warcraft Logs API (public reports only; 1,000 points an hour).
# The client ID and secret are not here: the cloud environment adds them to requests to forever.warcraftlogs.com.
# Ask for one thing at a time, and stop on "Too many requests": retrying can keep the limit locked.
set -euo pipefail
TOKEN_FILE=${WCL_TOKEN_FILE:-${TMPDIR:-/tmp}/wcl_token}
umask 077
if [ ! -s "$TOKEN_FILE" ] || [ -n "$(find "$TOKEN_FILE" -mtime +20)" ]; then
  curl -s -m 30 -d grant_type=client_credentials https://forever.warcraftlogs.com/oauth/token \
    | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["access_token"])' > "$TOKEN_FILE"
fi
python3 -I -c 'import json,sys; print(json.dumps({"query": sys.argv[1]}))' "$1" \
  | curl -s -m 40 -H @<(echo "Authorization: Bearer $(cat "$TOKEN_FILE")") -H 'Content-Type: application/json' -d @- https://www.warcraftlogs.com/api/v2/client
