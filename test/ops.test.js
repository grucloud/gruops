import { commandHost, systemHost } from "../test-support/host.js";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  stat,
  mkdtemp,
  rm,
  readFile,
  access,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { append, pipe, pluck, tap, get, callProp } from "riocuru";
import {
  run,
  file,
  directory,
  command,
  copy,
  systemd,
  httpCheck,
} from "gruops";

const assertEqual = (expected) => (actual) => assert.equal(actual, expected);

const assertDeepEqual = (expected) => (actual) =>
  assert.deepEqual(actual, expected);

const apply = run();
const preview = run({ check: true });

const temp = (t) =>
  pipe(
    tmpdir(),
    (base) => join(base, "gruops-"),
    mkdtemp,
    tap((root) => t.after(() => rm(root, { recursive: true, force: true })))
  );
const status = pluck("status");
const content = "a'\n$(exit 9) `false` $HOME ☃";
const absent = (path) => assert.rejects(access(path), { code: "ENOENT" });
const textIs = (expected) =>
  pipe((path) => readFile(path, "utf8"), assertEqual(expected));
const expectStatus = (expected) => pipe(status, assertDeepEqual(expected));
const provision = (root) =>
  pipe(
    root,
    () => ({
      tasks: [
        directory(`${root}/a'b`),
        file(`${root}/a'b/message`, content),
        command(`echo ready > "${root}/marker"`, { creates: `${root}/marker` }),
      ],
    }),
    tap(pipe(preview, expectStatus(["planned", "planned", "planned"]))),
    tap(pipe(() => `${root}/a'b`, absent)),
    tap(pipe(() => `${root}/marker`, absent)),
    tap(pipe(apply, expectStatus(["changed", "changed", "changed"]))),
    tap(pipe(() => `${root}/a'b/message`, textIs(content))),
    apply,
    expectStatus(["ok", "ok", "ok"]),
    () => ({ tasks: [file(`${root}/a'b/message`, "")] }),
    apply,
    () => `${root}/a'b/message`,
    textIs("")
  );
test("check, apply, repeat and replace quoted text", pipe(temp, provision));

test(
  "errors stop later tasks",
  pipe(temp, (root) =>
    pipe(
      root,
      () =>
        assert.rejects(
          apply({ tasks: [command("exit 7"), directory(`${root}/late`)] }),
          /local: command/
        ),
      () => `${root}/late`,
      absent
    )
  )
);
test(
  "refuse a symlink destination",
  pipe(temp, (root) =>
    pipe(
      root,
      () => symlink(root, `${root}/link`),
      () =>
        assert.rejects(
          apply({ tasks: [file(`${root}/link`, "oops")] }),
          /local: file/
        )
    )
  )
);
test("reject unsafe arguments", () => {
  assert.throws(() => file("relative", ""), /absolute/);
  assert.throws(() => command("bad\0"), /NUL/);
  assert.throws(
    () => apply({ hosts: ["-oProxyCommand=oops"], tasks: [] }),
    /Invalid/
  );
  assert.throws(
    () => apply({ hosts: ["local", "local"], tasks: [] }),
    /Duplicate/
  );
});
test("validate SSH options before starting any host", () => {
  assert.throws(
    () => apply({ hosts: ["web", { host: "web", sudo: true }], tasks: [] }),
    /Duplicate/
  );
  assert.throws(
    () => apply({ hosts: [{ host: "web", sudo: "false" }], tasks: [] }),
    /boolean/
  );
  assert.throws(
    () => apply({ hosts: [{ host: "web", sshConfig: "" }], tasks: [] }),
    /config path/
  );
  assert.throws(
    () => apply({ hosts: [{ host: "local", sudo: true }], tasks: [] }),
    /remote host/
  );
  assert.throws(
    () => apply({ hosts: [{ host: "local", sshConfig: "config" }], tasks: [] }),
    /remote host/
  );
});
const exec = promisify(execFile);
const cli = (...args) =>
  pipe(
    (root) =>
      exec(process.execPath, ["src/cli.js", ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: root,
          PATH: `${root}:${process.env.PATH}`,
        },
      }),
    get("stdout")
  );
const matches = (pattern) => (actual) => assert.match(actual, pattern);
test(
  "CLI runs the local example",
  pipe(
    temp,
    tap(pipe(cli("--check", "examples/local.js"), matches(/planned/))),
    tap(pipe(cli("examples/local.js"), matches(/changed/))),
    cli("examples/local.js"),
    matches(/ok/)
  )
);
const cliHosts = ({ root, one, two }) =>
  pipe(
    () =>
      writeFile(
        root + "/config file",
        `Host two
 HostName ${two.hostname}
 Port ${two.port}
 User ${two.username}
`
      ),
    () => [
      { ...one, host: "ops@one" },
      {
        host: "two",
        sshConfig: "~/config file",
        sudo: true,
        hostFingerprint: two.hostFingerprint,
        password: two.password,
      },
    ],
    (hosts) =>
      writeFile(
        root + "/play.mjs",
        `export default ({command})=>({hosts:${JSON.stringify(
          hosts
        )},tasks:[command("true")]})`
      ),
    () => root,
    cli(root + "/play.mjs"),
    matches(/^ops@one  changed  command\ntwo  changed  command/)
  )();
test("SSH keeps config and sudo per host and reports names in order", (t) =>
  pipe(t, temp, (root) =>
    pipe(
      () => ({ t, sudo: false }),
      commandHost,
      (one) =>
        pipe(
          () => ({ t, sudo: true }),
          commandHost,
          (two) => ({ root, one, two }),
          cliHosts
        )()
    )()
  ));

test(
  "CLI reports playbook errors with a nonzero exit",
  pipe(
    temp,
    tap((root) =>
      writeFile(
        `${root}/broken.mjs`,
        `import {command} from "${process.cwd()}/src/index.js"; export default {tasks:[command("exit 17")]}`
      )
    ),
    (root) =>
      assert.rejects(pipe(root, cli(`${root}/broken.mjs`)), {
        code: 1,
        stderr: /local: command/,
      })
  )
);

test(
  "check mode skips unguarded commands while apply repeats them",
  pipe(temp, (root) =>
    pipe(
      root,
      () => ({ tasks: [command(`printf x >> "${root}/log"`)] }),
      tap(preview),
      tap(pipe(() => `${root}/log`, absent)),
      tap(apply),
      apply,
      () => `${root}/log`,
      textIs("xx")
    )
  )
);

const binary = Buffer.from([0, 255, 10, 13, 128, 39, 0]);
const fixture = (name) => (root) =>
  symlink(join(process.cwd(), "test", "fixtures", name), `${root}/${name}`);
const put = (name, data) => (root) => writeFile(`${root}/${name}`, data);
const remove = (name) => (root) => rm(`${root}/${name}`);
const read = (name) => (root) => readFile(`${root}/${name}`);
const play = (options) =>
  `export default ({systemd})=>({hosts:[${JSON.stringify({
    ...options,
    host: "test-linux",
  })}], tasks:[systemd({name:"demo",executable:new URL("./exe",import.meta.url),unit:new URL("./unit",import.meta.url)})]})`;
const setup = (t) =>
  pipe(
    t,
    temp,
    tap(fixture("systemctl")),
    tap(put("exe", binary)),
    tap(put("unit", "unit v1")),
    tap((root) =>
      pipe(
        () => ({ t, root }),
        systemHost,
        play,
        (source) => writeFile(root + "/play.mjs", source)
      )()
    )
  );
const deploy =
  (...args) =>
  (root) =>
    pipe(root, cli(...args, `${root}/play.mjs`));
const events = (expected) =>
  pipe(read("events"), callProp("toString"), assertEqual(expected));
const initial = "upload\nupload\nreload\nenable\nrestart\n";
test(
  "systemd dry run, binary transfer, repeat, drift and stopped service",
  pipe(
    setup,
    tap(pipe(deploy("--check"), matches(/planned/))),
    tap(pipe(append("/events"), absent)),
    tap(pipe(deploy(), matches(/changed/))),
    tap(pipe(read("demo"), assertDeepEqual(binary))),
    tap(pipe(deploy(), matches(/ok/))),
    tap(events(initial)),
    tap(put("events", "")),
    tap(put("exe", "v2")),
    tap(deploy()),
    tap(events("upload\nrestart\n")),
    tap(put("events", "")),
    tap(put("unit", "unit v2")),
    tap(deploy()),
    tap(events("upload\nreload\nrestart\n")),
    tap(put("events", "")),
    tap(remove("active")),
    tap(deploy()),
    events("start\n")
  )
);
test(
  "failed restart is retried without re-uploading",
  pipe(
    setup,
    tap(put("fail", "")),
    tap((root) => assert.rejects(pipe(root, deploy()), /systemd demo/)),
    tap(remove("fail")),
    tap(deploy()),
    events(initial + "reload\nrestart\n")
  )
);

test(
  "a truncated upload leaves the installed executable intact",
  pipe(
    setup,
    tap(deploy()),
    tap(put("exe", "next")),
    tap(put("truncate", "")),
    tap((root) => assert.rejects(pipe(root, deploy()), /systemd demo/)),
    read("demo"),
    assertDeepEqual(binary)
  )
);

const copyBinary = (root) =>
  apply({
    tasks: [copy(`${root}/src`, `${root}/app's file`, { mode: "755" })],
  });
test(
  "copy repairs permissions and then skips the executable",
  pipe(
    temp,
    tap(put("src", binary)),
    tap(copyBinary),
    tap((root) => chmod(`${root}/app's file`, 0o600)),
    tap(
      pipe(copyBinary, status, (result) =>
        assert.deepEqual(result, ["changed"])
      )
    ),
    tap(
      pipe(append("/app's file"), stat, get("mode"), (mode) =>
        assert.equal(mode & 0o777, 0o755)
      )
    ),
    copyBinary,
    status,
    (result) => assert.deepEqual(result, ["ok"])
  )
);
test("reject invalid systemd names", () =>
  assert.throws(() => systemd({ name: "../bad" })));

test(
  "standalone async factory receives copy and respects --check",
  pipe(
    temp,
    tap(put("input", binary)),
    tap(
      put(
        "play.mjs",
        `export default async ({copy})=>({
 tasks:[copy(new URL("./input",import.meta.url),process.env.HOME+"/output")]
 })`
      )
    ),
    tap(pipe(deploy("--check"), matches(/planned/))),
    tap(pipe(append("/output"), absent)),
    tap(pipe(deploy(), matches(/changed/))),
    read("output"),
    assertDeepEqual(binary)
  )
);

test(
  "run accepts a factory and keeps its check setting",
  pipe(
    temp,
    (root) =>
      apply(({ directory }) => ({
        check: true,
        tasks: [directory(`${root}/preview`)],
      })),
    status,
    (result) => assert.deepEqual(result, ["planned"])
  )
);

test(
  "CLI explains invalid factory results",
  pipe(temp, tap(put("play.mjs", "export default () => undefined;")), (root) =>
    assert.rejects(pipe(root, deploy()), { code: 1, stderr: /tasks array/ })
  )
);

const modeIs = (expected) =>
  pipe(stat, get("mode"), (mode) => assert.equal(mode & 0o777, expected));
const checkFile = ({ runner, expected, content, options }) =>
  pipe(
    (path) => ({ tasks: [file(path, content, options)] }),
    runner,
    expectStatus([expected])
  );
test(
  "file detects mode drift in check mode and repairs permissions",
  pipe(
    temp,
    append("/config"),
    tap(
      checkFile({
        runner: apply,
        expected: "changed",
        content: "settings",
        options: { mode: "640" },
      })
    ),
    tap(modeIs(0o640)),
    tap((path) => chmod(path, 0o600)),
    tap(
      checkFile({
        runner: preview,
        expected: "planned",
        content: "settings",
        options: { mode: "640" },
      })
    ),
    tap(modeIs(0o600)),
    tap(
      checkFile({
        runner: apply,
        expected: "changed",
        content: "settings",
        options: { mode: "640" },
      })
    ),
    tap(modeIs(0o640)),
    checkFile({
      runner: apply,
      expected: "ok",
      content: "settings",
      options: { mode: "640" },
    })
  )
);
test(
  "createOnly skips initialization during preview and preserves existing settings",
  pipe(
    temp,
    append("/config"),
    tap(
      checkFile({
        runner: preview,
        expected: "planned",
        content: assert.fail,
        options: { createOnly: true },
      })
    ),
    tap(absent),
    tap(
      checkFile({
        runner: apply,
        expected: "changed",
        content: () => "original",
        options: {
          mode: "600",
          createOnly: true,
        },
      })
    ),
    tap(modeIs(0o600)),
    tap(
      checkFile({
        runner: apply,
        expected: "ok",
        content: assert.fail,
        options: { mode: "644", createOnly: true },
      })
    ),
    tap(modeIs(0o600)),
    textIs("original")
  )
);
test("reject malformed file options and HTTP checks", () => {
  assert.throws(() => file("/tmp/test", "", { mode: "777;exit" }), /octal/);
  assert.throws(
    () => file("/tmp/test", "", { createOnly: "false" }),
    /boolean/
  );
  assert.throws(() => httpCheck({ url: "file:///tmp/test" }), /HTTP/);
  assert.throws(
    () => httpCheck({ url: "http://localhost", status: 900 }),
    /status/
  );
  assert.throws(
    () => httpCheck({ url: "http://localhost", retries: -1 }),
    /retry/
  );
});

const httpFixture = (t) =>
  pipe(
    [503, 204, 404],
    (codes) =>
      createServer((request, response) =>
        response.writeHead(codes.shift()).end()
      ),
    tap((server) => t.after(() => server.close())),
    callProp("listen", 0, "127.0.0.1"),
    tap((server) => once(server, "listening")),
    (server) => `http://127.0.0.1:${server.address().port}/health`
  );

test(
  "httpCheck skips preview, retries 503, accepts 204 and rejects unexpected status",
  pipe(httpFixture, (url) =>
    pipe(
      url,
      () => ({ tasks: [httpCheck({ url, status: 204, retries: 1 })] }),
      tap(pipe(preview, expectStatus(["planned"]))),
      apply,
      expectStatus(["ok"]),
      () =>
        assert.rejects(
          apply({ tasks: [httpCheck({ url })] }),
          /Expected HTTP 200, got 404/
        )
    )
  )
);

test("SSH rejects a mismatched pinned host key before running tasks", (t) =>
  pipe(
    () => ({ t, sudo: false }),
    commandHost,
    (options) =>
      assert.rejects(
        apply({
          hosts: [
            { ...options, host: "wrong-key", hostFingerprint: "SHA256:wrong" },
          ],
          tasks: [command("true")],
        }),
        /Untrusted SSH host key/
      )
  )());

test(
  "named and positional task options produce the same deployment",
  pipe(temp, (root) =>
    pipe(
      root,
      tap(put("source", binary)),
      () => ({
        tasks: [
          file({ path: root + "/config", content, mode: "640" }),
          copy({ source: root + "/source", path: root + "/dest", mode: "755" }),
          command({
            script: `touch "${root}/marker"`,
            creates: root + "/marker",
          }),
        ],
      }),
      apply,
      expectStatus(["changed", "changed", "changed"]),
      () => ({
        tasks: [
          file(root + "/config", content, { mode: "640" }),
          copy(root + "/source", root + "/dest", { mode: "755" }),
          command("exit 1", { creates: root + "/marker" }),
        ],
      }),
      apply,
      expectStatus(["ok", "ok", "ok"])
    )
  )
);
