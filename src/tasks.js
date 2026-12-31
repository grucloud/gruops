import assert from "node:assert/strict";
import {
  pipe,
  objOf,
  first,
  size,
  tap,
  isString,
  and,
  get,
  not,
  when,
  isFunction,
  switchCase,
  eq,
  applyTo,
  replaceAll,
} from "riocuru";

export const quote = pipe(
  tap((value) => assert(isString(value), "Expected text")),
  tap((value) => assert(!value.includes("\0"), "NUL in task argument")),
  replaceAll("'", "'\\''"),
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

const destination = pipe(
  target,
  (path) => `p=${path}
[ ! -L "$p" ] || exit 2
if [ -e "$p" ]; then [ -f "$p" ] || exit 2; fi`
);

const writeText = `tmp=$(mktemp "$p.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
printf '%s' "$content" > "$tmp"
if [ -n "$mode" ]; then chmod "$mode" "$tmp"; fi`;

// Only resolve initial content when a host actually needs the file.
const initialFile = ({ path, content, mode = "" }) => ({
  perform: ({ shell, check }) =>
    pipe(
      path,
      destination,
      (dest) => `set -eu
${dest}
if [ ! -e "$p" ]; then printf missing; fi`,
      shell,
      tap.if(
        and(get("stdout"), not(check)),
        pipe(
          () => content,
          when(isFunction, applyTo()),
          quote,
          (text) => ({ text, dest: destination(path) }),
          ({ text, dest }) => `set -eu
${dest}
content=${text}
mode=${mode}
${writeText}
ln "$tmp" "$p"`,
          shell
        )
      )
    ),
});

const managedFile = ({ path, content, mode = "" }) => ({
  probe: `${destination(path)}
content=${quote(content)}
mode=${mode}
actual=
if [ -e "$p" ]; then
  if printf '%s' "$content" | cmp -s - "$p"; then
    [ -n "$mode" ] || exit 0
    actual=$(stat -c %a "$p" 2>/dev/null || stat -f %Lp "$p")
    [ "$(printf '%03d' "$actual")" != "$mode" ] || exit 0
  else
    [ "$?" -eq 1 ] || exit 2
  fi
fi`,
  apply: `if [ -n "$actual" ]; then
  chmod "$mode" "$p"
else
  ${writeText}
  mv -f "$tmp" "$p"
fi`,
});

// Existing playbooks also pass the required fields positionally.
export const taskOptions =
  (normalize, build) =>
  (...args) =>
    pipe(args, switchCase(eq(size, 1), first, normalize), build);

export const file = taskOptions(
  ([path, content, options]) => ({ ...options, path, content }),
  ({ path, content, mode, createOnly = false }) =>
    pipe(
      { path, content, mode, createOnly },
      tap(() =>
        assert([false, true].includes(createOnly), "createOnly must be boolean")
      ),
      tap.if(not(eq(get("mode"), undefined)), () =>
        assert.match(mode, /^[0-7]{3}$/, "Expected three octal digits")
      ),
      switchCase(get("createOnly"), initialFile, managedFile),
      (task) => ({ name: `file ${path}`, ...task })
    )
);

export const command = taskOptions(
  ([script, options]) => ({ ...options, script }),
  pipe(when(isString, objOf("script")), ({ script, creates }) =>
    pipe(
      creates,
      switchCase(eq(undefined), { name: "command", probe: "" }, (path) => ({
        name: `command creating ${path}`,
        probe: `if [ -e ${target(path)} ]; then exit 0; fi`,
      })),
      ({ name, probe }) => ({
        name,
        probe,
        apply: `sh -ec ${quote(script)} </dev/null`,
      })
    )
  )
);
