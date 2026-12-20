import { assertMatch } from "../src/assertions.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { withClient } from "../src/ssh.js";
import test from "node:test";
import { all, callProp, get, pipe, pluck, tap } from "riocuru";
import { run } from "gruops";

const host = "lima-debian";
const sshConfig = join(
  process.env.LIMA_HOME ?? join(homedir(), ".lima"),
  "debian",
  "ssh.config"
);
const connection = { host, sshConfig };

const ssh = (script) =>
  withClient({ options: connection, run: callProp("execute", script) });

const setup = (t) =>
  pipe(
    "test -f /etc/debian_version && mktemp -d /tmp/gruops.XXXXXXXXXX",
    ssh,
    get("stdout"),
    callProp("trim"),
    tap(assertMatch(/^\/tmp\/gruops\.[a-zA-Z0-9]{10}$/)),
    tap((root) => t.after(() => ssh(`rm -rf -- '${root}'`)))
  );

const expectStatus = (status) =>
  pipe(pluck("status"), (actual) =>
    assert.deepEqual(actual, [status, status, status])
  );

const deploy =
  (root) =>
  ({ directory, file, copy }) => ({
    hosts: [connection],
    tasks: [
      directory(`${root}/app`),
      file({
        path: `${root}/app/message`,
        content: "hello Debian\n",
        mode: "640",
        createOnly: true,
      }),
      copy({
        source: new URL("../src/cli.js", import.meta.url),
        path: `${root}/app/cli`,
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
      tap(pipe(() => `test ! -e '${root}/app'`, ssh)),
      tap(pipe(run(), expectStatus("changed"))),
      tap(
        pipe(
          () =>
            `test -x '${root}/app/cli' && test "$(stat -c %a '${root}/app/message')" = 640 && grep -qx 'hello Debian' '${root}/app/message'`,
          ssh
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
    tap(
      pipe(
        ({ executable }) => ({
          options: connection,
          run: callProp("download", { from: "/usr/bin/sleep", to: executable }),
        }),
        withClient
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
sudo -n cmp "/proc/$pid/exe" "$exe"
test "$(stat -c %a "$exe")" = 755
test "$(stat -c %a "/etc/systemd/system/$unit")" = 644
stat -c '%i %y %a' "$exe" "/etc/systemd/system/$unit"
echo "$pid"
systemctl show "$unit" -p InvocationID --value`,
  ssh,
  get("stdout"),
  callProp("trim"),
  callProp("split", "\n"),
  ([binary, unit, pid, invocation]) => ({ binary, unit, pid, invocation }),
  tap(({ invocation }) => assert.match(invocation, /^[a-f0-9]{32}$/))
);

const servicePlay =
  (options) =>
  ({ systemd }) => ({
    hosts: [{ ...connection, sudo: true }],
    tasks: [systemd(options)],
  });

const deployService = ({ expected, options }) =>
  pipe(servicePlay, run(options), pluck("status"), (actual) =>
    assert.deepEqual(actual, [expected])
  );

const applyAndInspect = (expected) =>
  pipe(tap(deployService({ expected })), serviceState);

test(
  "Deploy a Linux executable and systemd unit twice without restarting or replacing files",
  { timeout: 60000 },
  pipe(
    serviceFixture,
    tap(deployService({ expected: "planned", options: { check: true } })),
    tap(
      pipe(
        ({ name }) =>
          `test ! -e /usr/local/bin/${name} && test ! -e /etc/systemd/system/${name}.service`,
        ssh
      )
    ),
    all.series([
      pipe(
        tap(deployService({ expected: "changed" })),
        tap(
          pipe(({ name }) => `cmp /usr/bin/sleep /usr/local/bin/${name}`, ssh)
        ),
        serviceState
      ),
      applyAndInspect("ok"),
    ]),
    ([before, after]) => assert.deepEqual(after, before)
  )
);

// Linux ignores trailing ELF data. Change the bytes without changing ExecStart.
const updateBinary = ({ executable }) => appendFile(executable, "gruops-v2");

const updateUnit = ({ unit }) =>
  appendFile(unit, "\n[Service]\nEnvironment=GRUOPS_REVISION=2\n");

const verifyUpdate = ({ update, verifyProcess, verifyFiles }) =>
  pipe(
    all.series([
      serviceState,
      pipe(
        tap(update),
        tap(deployService({ expected: "planned", options: { check: true } })),
        serviceState
      ),
      pipe(applyAndInspect("changed"), tap(verifyProcess)),
      applyAndInspect("ok"),
    ]),
    ([before, preview, after, repeat]) => {
      assert.deepEqual(preview, before);
      assert.notEqual(after.invocation, before.invocation);
      assert.notEqual(after.pid, before.pid);
      verifyFiles({ before, after });
      assert.deepEqual(repeat, after);
    }
  );

test(
  "Restart on binary and unit changes only, never during preview or an unchanged apply",
  { timeout: 60000 },
  pipe(
    serviceFixture,
    tap(deployService({ expected: "changed" })),
    tap(
      verifyUpdate({
        update: updateBinary,
        verifyProcess: ({ pid }) =>
          ssh(`sudo -n tail -c 9 /proc/${pid}/exe | grep -qx gruops-v2`),
        verifyFiles: ({ before, after }) => {
          assert.notEqual(after.binary, before.binary);
          assert.equal(after.unit, before.unit);
        },
      })
    ),
    verifyUpdate({
      update: updateUnit,
      verifyProcess: ({ pid }) =>
        ssh(`sudo -n grep -zqx GRUOPS_REVISION=2 /proc/${pid}/environ`),
      verifyFiles: ({ before, after }) => {
        assert.notEqual(after.unit, before.unit);
        assert.equal(after.binary, before.binary);
      },
    })
  )
);
