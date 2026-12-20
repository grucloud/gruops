import test from "node:test";
import assert from "node:assert/strict";
import {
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
import { pipe, pluck, tap, get } from "riocuru";
import { run, file, directory, command } from "gruops";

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
        () => run({ tasks, check: true }),
        status,
        tap((result) =>
          assert.deepEqual(result, ["planned", "planned", "planned"])
        ),
        () => absent(`${root}/a'b`),
        () => absent(`${root}/marker`),
        () => run({ tasks }),
        status,
        tap((result) =>
          assert.deepEqual(result, ["changed", "changed", "changed"])
        ),
        () => `${root}/a'b/message`,
        textIs(content),
        () => run({ tasks }),
        status,
        tap((result) => assert.deepEqual(result, ["ok", "ok", "ok"])),
        () => run({ tasks: [file(`${root}/a'b/message`, "")] }),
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
          run({ tasks: [command("exit 7"), directory(`${root}/late`)] }),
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
          run({ tasks: [file(`${root}/link`, "oops")] }),
          /local: file/
        )
    )
  )
);
test("reject unsafe arguments", () => {
  assert.throws(() => file("relative", ""), /absolute/);
  assert.throws(() => command("bad\0"), /NUL/);
  assert.throws(
    () => run({ hosts: ["-oProxyCommand=oops"], tasks: [] }),
    /Invalid/
  );
  assert.throws(
    () => run({ hosts: ["local", "local"], tasks: [] }),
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
          () => run({ tasks, check: true }),
          () => absent(`${root}/log`),
          () => run({ tasks }),
          () => run({ tasks }),
          () => `${root}/log`,
          textIs("xx")
        )
    )
  )
);
