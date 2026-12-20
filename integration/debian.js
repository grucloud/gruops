import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { all, callProp, get, pipe, pluck, tap } from "riocuru";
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

const serviceFixture = (t) =>
  pipe(
    tmpdir(),
    (base) => join(base, "gruops-"),
    mkdtemp,
    tap((dir) => t.after(() => rm(dir, { recursive: true, force: true }))),
    (dir) => ({
      name: `gruops-test-${randomUUID()}`,
      executable: join(dir, "sleep"),
      unit: join(dir, "sleep.service"),
    }),
    tap(({ executable }) =>
      pipe(
        "cat /usr/bin/sleep",
        (script) =>
          exec("ssh", ["-T", "-o", "BatchMode=yes", host, script], {
            encoding: "buffer",
          }),
        get("stdout"),
        (data) => writeFile(executable, data)
      )
    ),
    tap(({ name, unit }) =>
      writeFile(
        unit,
        `[Unit]
Description=GruOps integration test

[Service]
Type=exec
DynamicUser=yes
ExecStart=/usr/local/bin/${name} infinity

[Install]
WantedBy=multi-user.target
`
      )
    ),
    tap(({ name }) => t.after(() => cleanupService(name)))
  );

const cleanupService = (name) =>
  ssh(`set -eu
if [ -f /etc/systemd/system/${name}.service ]; then
  sudo -n systemctl disable --now ${name}.service
fi
sudo -n rm -f /etc/systemd/system/${name}.service /usr/local/bin/${name} /run/gruops-${name}.binary /run/gruops-${name}.unit
sudo -n systemctl daemon-reload
test ! -e /etc/systemd/system/multi-user.target.wants/${name}.service
`);

const serviceState = pipe(
  get("name"),
  (id) => `set -eu
unit=${id}.service
exe=/usr/local/bin/${id}
systemctl is-enabled --quiet "$unit"
systemctl is-active --quiet "$unit"
pid=$(systemctl show "$unit" -p MainPID --value)
test "$pid" -gt 0
test "$(sudo -n readlink /proc/$pid/exe)" = "$exe"
cmp /usr/bin/sleep "$exe"
test "$(stat -c %a "$exe")" = 755
test "$(stat -c %a "/etc/systemd/system/$unit")" = 644
stat -c '%i %y %a' "$exe" "/etc/systemd/system/$unit"
systemctl show "$unit" -p MainPID -p InvocationID`,
  ssh,
  get("stdout")
);

const servicePlay =
  (options) =>
  ({ systemd }) => ({
    hosts: ["lima-debian-sudo"],
    tasks: [systemd(options)],
  });

const deployService = (expected, options) =>
  pipe(servicePlay, run(options), pluck("status"), (actual) =>
    assert.deepEqual(actual, [expected])
  );

test(
  "Deploy a Linux executable and systemd unit twice without restarting or replacing files",
  { timeout: 60000 },
  pipe(
    serviceFixture,
    tap(deployService("planned", { check: true })),
    tap(({ name }) =>
      ssh(
        `test ! -e /usr/local/bin/${name} && test ! -e /etc/systemd/system/${name}.service`
      )
    ),
    all.series([
      pipe(tap(deployService("changed")), serviceState),
      pipe(tap(deployService("ok")), serviceState),
    ]),
    ([before, after]) => assert.equal(after, before)
  )
);
