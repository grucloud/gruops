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
import { pipe, pluck, tap, get, callProp } from "riocuru";
import { run, file, directory, command, copy, systemd } from "gruops";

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
  pipe(
    (path) => readFile(path, "utf8"),
    (actual) => assert.equal(actual, expected)
  );
const provision = (root) =>
  pipe(
    root,
    () => [
      directory(`${root}/a'b`),
      file(`${root}/a'b/message`, content),
      command(`echo ready > "${root}/marker"`, { creates: `${root}/marker` }),
    ],
    (tasks) =>
      pipe(
        tasks,
        () => preview({ tasks }),
        status,
        tap((result) =>
          assert.deepEqual(result, ["planned", "planned", "planned"])
        ),
        () => absent(`${root}/a'b`),
        () => absent(`${root}/marker`),
        () => apply({ tasks }),
        status,
        tap((result) =>
          assert.deepEqual(result, ["changed", "changed", "changed"])
        ),
        () => `${root}/a'b/message`,
        textIs(content),
        () => apply({ tasks }),
        status,
        tap((result) => assert.deepEqual(result, ["ok", "ok", "ok"])),
        () => apply({ tasks: [file(`${root}/a'b/message`, "")] }),
        () => `${root}/a'b/message`,
        textIs("")
      )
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
      () => absent(`${root}/late`)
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
test(
  "SSH sends scripts on stdin and reports hosts in order",
  pipe(
    temp,
    tap((root) =>
      writeFile(
        `${root}/ssh`,
        '#!/bin/sh\n[ "$1" = "-T" ] && [ "$7" = "sh -s" ] || exit 1\nexec sh -s\n',
        { mode: 0o700 }
      )
    ),
    tap((root) =>
      writeFile(
        `${root}/play.mjs`,
        `import {command} from "${process.cwd()}/src/index.js"; export default {hosts:["ops@one","two"],tasks:[command("true")]}`
      )
    ),
    (root) => pipe(root, cli(`${root}/play.mjs`)),
    matches(/^ops@one  changed  command\ntwo  changed  command/)
  )
);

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
      () => [command(`printf x >> "${root}/log"`)],
      (tasks) =>
        pipe(
          tasks,
          () => preview({ tasks }),
          () => absent(`${root}/log`),
          () => apply({ tasks }),
          () => apply({ tasks }),
          () => `${root}/log`,
          textIs("xx")
        )
    )
  )
);

const binary = Buffer.from([0, 255, 10, 13, 128, 39, 0]);
const fixture = (name) => (root) =>
  symlink(join(process.cwd(), "test", "fixtures", name), `${root}/${name}`);
const put = (name, data) => (root) => writeFile(`${root}/${name}`, data);
const remove = (name) => (root) => rm(`${root}/${name}`);
const read = (name) => (root) => readFile(`${root}/${name}`);
const play = `export default ({systemd})=>({hosts:["test-linux"], tasks:[systemd({name:"demo",executable:new URL("./exe",import.meta.url),unit:new URL("./unit",import.meta.url)})]})`;
const setup = pipe(
  temp,
  tap(fixture("ssh")),
  tap(fixture("systemctl")),
  tap(put("exe", binary)),
  tap(put("unit", "unit v1")),
  tap(put("play.mjs", play))
);
const deploy =
  (...args) =>
  (root) =>
    pipe(root, cli(...args, `${root}/play.mjs`));
const events = (expected) =>
  pipe(read("events"), callProp("toString"), (actual) =>
    assert.equal(actual, expected)
  );
const initial = "upload\nupload\nreload\nenable\nrestart\n";
test(
  "systemd dry run, binary transfer, repeat, drift and stopped service",
  pipe(
    setup,
    tap(pipe(deploy("--check"), matches(/planned/))),
    tap((root) => absent(`${root}/events`)),
    tap(pipe(deploy(), matches(/changed/))),
    tap(pipe(read("demo"), (data) => assert.deepEqual(data, binary))),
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
    (data) => assert.deepEqual(data, binary)
  )
);

const copyBinary = (root) =>
  apply({ tasks: [copy(`${root}/src`, `${root}/app's file`, { mode: "755" })] });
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
      pipe(
        (root) => stat(`${root}/app's file`),
        get("mode"),
        (mode) => assert.equal(mode & 0o777, 0o755)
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
    tap((root) => absent(`${root}/output`)),
    tap(pipe(deploy(), matches(/changed/))),
    read("output"),
    (data) => assert.deepEqual(data, binary)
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
