import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  pipe,
  callProp,
  all,
  identity,
  and,
  get,
  tap,
  map,
  not,
  isEmpty,
  some,
} from "riocuru";
import { target, taskOptions } from "./tasks.js";

const digest = (input) =>
  pipe(
    createHash("sha256"),
    callProp("update", input),
    callProp("digest", "hex")
  );

const inspect = ({ source, path, mode, pending = "" }) =>
  pipe(
    source,
    readFile,
    all({
      input: identity,
      path,
      mode,
      pending,
      hash: digest,
    })
  );

const probe = ({ path, mode, hash }) => `set -eu
p=${target(path)}
[ ! -L "$p" ] || exit 2
if [ -e "$p" ]; then
  [ -f "$p" ] || exit 2
  sum=$(sha256sum < "$p")
  mode=$(stat -c %a "$p" 2>/dev/null || stat -f %Lp "$p")
  if [ "\${sum%% *}" = "${hash}" ] && [ "$mode" = "${mode}" ]; then exit 0; fi
fi
printf changed
`;

// Verify the received bytes before replacing a running executable.
const install = ({ input, path, mode, hash, pending }) => ({
  input,
  script: `set -eu
p=${target(path)}
[ ! -L "$p" ] && [ ! -d "$p" ] || exit 2
tmp=$(mktemp "$p.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
sum=$(sha256sum < "$tmp")
[ "\${sum%% *}" = "${hash}" ] || exit 3
chmod ${mode} "$tmp"
${pending}
mv -f "$tmp" "$p"
`,
});

const changed = pipe(get("stdout"), not(isEmpty));
const transfer =
  ({ shell, upload, check }) =>
  (item) =>
    pipe(
      item,
      probe,
      shell,
      tap.if(and(not(check), changed), () => pipe(item, install, upload))
    );

const artifact = ({ source, path, mode, pending }) =>
  pipe(
    mode,
    tap((value) => assert.match(value, /^[0-7]{3}$/)),
    () => ({ source, path, mode, pending })
  );

export const copy = taskOptions(
  ([source, path, options]) => ({ ...options, source, path }),
  ({ source, path, mode = "644" }) => ({
    name: `copy ${path}`,
    perform: (context) =>
      pipe({ source, path, mode }, artifact, inspect, transfer(context)),
  })
);

const reconcile = ({ name, check, dirty }) => `set -eu
unit=${name}.service
bin_pending=/run/gruops-${name}.binary
unit_pending=/run/gruops-${name}.unit
if [ "${dirty}" = false ] && [ ! -e "$bin_pending" ] && [ ! -e "$unit_pending" ] &&
   systemctl is-enabled --quiet "$unit" && systemctl is-active --quiet "$unit"; then exit 0; fi
if [ "${check}" = false ]; then
  if [ -e "$unit_pending" ]; then systemctl daemon-reload; fi
  systemctl is-enabled --quiet "$unit" || systemctl enable "$unit"
  if [ -e "$bin_pending" ] || [ -e "$unit_pending" ]; then
    systemctl restart "$unit"
  else
    systemctl is-active --quiet "$unit" || systemctl start "$unit"
  fi
  systemctl is-active --quiet "$unit"
  rm -f "$bin_pending" "$unit_pending"
fi
printf changed
`;

const deploy =
  ({ name, executable, unit }) =>
  (context) =>
    pipe(
      { name, executable, unit },
      all([
        () =>
          inspect({
            source: executable,
            path: `/usr/local/bin/${name}`,
            mode: "755",
            pending: `touch /run/gruops-${name}.binary`,
          }),
        () =>
          inspect({
            source: unit,
            path: `/etc/systemd/system/${name}.service`,
            mode: "644",
            pending: `touch /run/gruops-${name}.unit`,
          }),
      ]),
      map.series(transfer(context)),
      some(changed),
      (dirty) => ({ name, check: Boolean(context.check), dirty }),
      reconcile,
      context.shell
    );

export const systemd = ({ name, executable, unit }) =>
  pipe(
    name,
    tap((value) => assert.match(value, /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/)),
    () => ({
      name: `systemd ${name}.service`,
      perform: deploy({ name, executable, unit }),
    })
  );
