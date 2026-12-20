import assert from "node:assert/strict";
import { pipe, tap, switchCase, get } from "riocuru";
import { quote } from "./tasks.js";

// Execute on the target so loopback addresses refer to the deployed service.
const request = ({ url, status, retries }) => `set -eu
remaining=${retries}
while :; do
  if code=$(curl -q -gsS --max-time 5 -o /dev/null -w '%{http_code}' -- ${quote(
    url
  )}); then
    [ "$code" != "${status}" ] || exit 0
  else
    code="connection failed"
  fi
  if [ "$remaining" -eq 0 ]; then
    echo "Expected HTTP ${status}, got $code" >&2
    exit 1
  fi
  remaining=$((remaining - 1))
  sleep 1
done`;

export const httpCheck = ({ url, status = 200, retries = 0 }) =>
  pipe(
    { url, status, retries },
    tap(() => {
      assert.match(url, /^https?:\/\//i, "Expected an HTTP or HTTPS URL");
      assert(Number.isInteger(status), "Expected an integer HTTP status");
      assert.match(String(status), /^[1-5][0-9]{2}$/, "Invalid HTTP status");
      assert(Number.isSafeInteger(retries), "Expected an integer retry count");
      assert(retries >= 0, "Invalid retry count");
    }),
    request,
    (script) => ({
      name: `HTTP ${status} ${new URL(url).origin}`,
      perform: switchCase(get("check"), { stdout: "planned" }, ({ shell }) =>
        shell(script)
      ),
    })
  );
