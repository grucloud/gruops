import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepend,
  pipe,
  tryCatch,
  tap,
  get,
  callProp,
  switchCase,
} from "riocuru";
import { withClient } from "./ssh.js";

// Keep playbook content out of process arguments. Only the install step
// needs sudo; both staging directories belong to the connecting user.
const stage =
  ({ upload, local, remote }, name) =>
  (bytes) =>
    pipe(
      name,
      (file) => ({ from: join(local, file), to: remote + "/" + file }),
      tap(({ from }) => writeFile(from, bytes, { mode: 0o600 })),
      upload
    );

const runScript = ({ context, redirect = "" }) =>
  pipe(
    stage(context, "task"),
    () => context.shell + " " + context.remote + "/task" + redirect,
    context.execute
  );

const transport = (context) => ({
  shell: runScript({ context }),
  upload: ({ script, input }) =>
    pipe(
      input,
      stage(context, "input"),
      () => script,
      runScript({ context, redirect: " < " + context.remote + "/input" })
    ),
});

const cleanup = (execute) => pipe(prepend("rm -rf -- "), execute);

const remoteDirectory = ({ execute, run }) =>
  pipe(
    "mktemp -d /tmp/gruops.XXXXXXXXXX",
    execute,
    get("stdout"),
    callProp("trim"),
    tap((path) => assert.match(path, /^\/tmp\/gruops\.[A-Za-z0-9]{10}$/)),
    tryCatch(run, undefined, cleanup(execute))
  );

const localDirectory = (run) =>
  pipe(
    "gruops-",
    (prefix) => join(tmpdir(), prefix),
    mkdtemp,
    tryCatch(run, undefined, (local) =>
      rm(local, { recursive: true, force: true })
    )
  );

export const withRemote = ({ host, run }) =>
  withClient({
    options: host,
    run: ({ execute, upload }) =>
      localDirectory((local) =>
        remoteDirectory({
          execute,
          run: (remote) =>
            pipe(
              host,
              get("sudo"),
              switchCase(Boolean, "sudo -n sh", "sh"),
              (shell) => ({ local, remote, execute, upload, shell }),
              transport,
              run
            ),
        })
      ),
  });
