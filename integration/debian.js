import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { callProp, get, pipe, pluck, tap } from "riocuru";
import { run } from "gruops";

const host = "lima-debian";
const exec = promisify(execFile);
const ssh = (script) =>
  exec("ssh", ["-T", "-o", "BatchMode=yes", host, script]);
const setup = (t) =>
  pipe(
    "test -f /etc/debian_version && mktemp -d /tmp/gruops.XXXXXXXXXX",
    ssh,
    get("stdout"),
    callProp("trim"),
    tap((root) => assert.match(root, /^\/tmp\/gruops\.[a-zA-Z0-9]{10}$/)),
    tap((root) => t.after(() => ssh(`rm -rf -- '${root}'`)))
  );

const expectStatus = (status) =>
  pipe(pluck("status"), (actual) =>
    assert.deepEqual(actual, [status, status, status])
  );
const deploy =
  (root) =>
  ({ directory, file, copy }) => ({
    hosts: [host],
    tasks: [
      directory(`${root}/app`),
      file(`${root}/app/message`, "hello Debian\n"),
      copy(new URL("../src/cli.js", import.meta.url), `${root}/app/cli`, {
        mode: "755",
      }),
    ],
  });

test(
  "GruOps over SSH to Lima Debian",
  { timeout: 60000 },
  pipe(setup, (root) =>
    pipe(
      root,
      deploy,
      tap(pipe(run({ check: true }), expectStatus("planned"))),
      tap(() => ssh(`test ! -e '${root}/app'`)),
      tap(pipe(run(), expectStatus("changed"))),
      tap(() =>
        ssh(
          `test -x '${root}/app/cli' && grep -qx 'hello Debian' '${root}/app/message'`
        )
      ),
      run(),
      expectStatus("ok")
    )
  )
);
