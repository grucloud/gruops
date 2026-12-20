import assert from "node:assert/strict";
import {
  pipe,
  tap,
  callProp,
  isString,
  switchCase,
  identity,
  eq,
} from "riocuru";

export const quote = pipe(
  tap((value) => assert(isString(value), "Expected text")),
  tap((value) => assert(!value.includes("\0"), "NUL in task argument")),
  callProp("replaceAll", "'", "'\\''"),
  (value) => `'${value}'`
);
export const target = pipe(
  tap((value) =>
    assert(
      /^\/.*[^/]$/.test(value),
      "Use an absolute path without a trailing slash"
    )
  ),
  quote
);

export const directory = (path) => ({
  name: `directory ${path}`,
  probe: `p=${target(path)}
[ ! -L "$p" ] || exit 2
if [ -d "$p" ]; then exit 0; fi
[ ! -e "$p" ] || exit 2`,
  apply: 'mkdir -p "$p"',
});

export const file = (path, content) => ({
  name: `file ${path}`,
  probe: `p=${target(path)}
[ ! -L "$p" ] || exit 2
content=${quote(content)}
if [ -e "$p" ]; then
  [ -f "$p" ] || exit 2
  if printf '%s' "$content" | cmp -s - "$p"; then exit 0; else [ "$?" -eq 1 ] || exit 2; fi
fi`,
  apply: `tmp=$(mktemp "$p.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
printf '%s' "$content" > "$tmp"
mv -f "$tmp" "$p"`,
});

export const command = (script, { creates } = {}) =>
  pipe(
    creates,
    switchCase(
      eq(identity, undefined),
      { name: "command", probe: "" },
      (path) => ({
        name: `command creating ${path}`,
        probe: `if [ -e ${target(path)} ]; then exit 0; fi`,
      })
    ),
    ({ name, probe }) => ({
      name,
      probe,
      apply: `sh -ec ${quote(script)} </dev/null`,
    })
  );
