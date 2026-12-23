import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { testServer } from "@grucloud/ssh/test-server";
import {
  all,
  pipe,
  callProp,
  switchCase,
  eq,
  isIn,
  tap,
  tryCatch,
  get,
} from "riocuru";

const exec = promisify(execFile);
const directory = "/tmp/gruops.abcdefghij";
const makeDirectory = "mktemp -d /tmp/gruops.XXXXXXXXXX";
const cleanup = "rm -rf -- " + directory;
const runScript = "sh " + directory + "/task";
const upload = runScript + " < " + directory + "/input";

// Run only the systemd fixture scripts, with all install paths inside the test directory.
const rebase = pipe(
  callProp("toString"),
  callProp("replaceAll", "/usr/local/bin/", "./"),
  callProp("replaceAll", "/etc/systemd/system/", "./"),
  callProp("replaceAll", "/run/gruops-", "./gruops-"),
  callProp("replaceAll", "systemctl ", "./systemctl ")
);
const execute = ({ root, input, script }) =>
  pipe(
    // eslint-disable-next-line riocuru/prefer-all -- all would await job, whose child is used first
    () => ({ job: exec("sh", ["-c", script], { cwd: root }) }),
    tap(({ job }) => job.child.stdin.end(input)),
    get("job")
  )();
const install = (root) => (files) => (command) =>
  pipe(
    command,
    tap(pipe(isIn([runScript, upload]), assert)),
    () => files.get(directory + "/task"),
    rebase,
    (script) =>
      pipe(
        command,
        switchCase(
          eq(upload),
          () => ({
            root,
            input: files.get(directory + "/input"),
            script:
              "echo upload >> events\n" +
              script.replace(
                'cat > "$tmp"',
                'if [ -e truncate ]; then head -c 1; else cat; fi > "$tmp"'
              ),
          }),
          () => ({ root, input: "", script })
        ),
        execute
      )
  );
const respond = ({ state, handler }) =>
  tryCatch(
    switchCase(
      eq(makeDirectory),
      () => ({ stdout: directory }),
      eq(cleanup),
      pipe(
        tap(() => state.files.clear()),
        () => ({})
      ),
      handler(state.files)
    ),
    all({ code: 1, stderr: get("message") })
  );
const start = ({ t, handler, state = {} }) =>
  pipe(
    () => ({ username: "ops", exec: (command) => state.exec(command) }),
    testServer,
    tap((server) => {
      state.exec = respond({ state: server, handler });
      t.after(() => server.close());
      t.after(() =>
        assert.equal(server.files.size, 0, "Uncleaned SFTP staging files")
      );
    }),
    get("options")
  )();
export const systemHost = ({ t, root }) => start({ t, handler: install(root) });
export const commandHost = ({ t, sudo }) =>
  start({
    t,
    handler: (files) =>
      pipe(
        tap((actual) => {
          assert.equal(
            actual,
            pipe(sudo, switchCase(Boolean, `sudo -n ${runScript}`, runScript))
          );
          assert.match(files.get(directory + "/task").toString(), /true/);
        }),
        () => ({ stdout: "changed" })
      ),
  });
