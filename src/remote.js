import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipe, tryCatch, tap, get, callProp, switchCase } from "riocuru";
import { connectHost } from "./ssh.js";

// Keep playbook content out of process arguments. Only the install step
// needs sudo; both staging directories belong to the connecting user.
const stage =
  ({ client, local, remote }, name) =>
  (bytes) =>
    pipe(
      name,
      (file) => ({ from: join(local, file), to: remote + "/" + file }),
      tap(({ from }) => writeFile(from, bytes, { mode: 0o600 })),
      client.putFile
    );
const execute = (context, redirect = "") =>
  pipe(stage(context, "task"), () =>
    context.client.exec(
      context.shell + " " + context.remote + "/task" + redirect
    )
  );
const transport = (context) => ({
  shell: execute(context),
  upload: ({ script, input }) =>
    pipe(
      input,
      stage(context, "input"),
      () => script,
      execute(context, " < " + context.remote + "/input")
    ),
});
const cleanup = (client) => (remote) => client.exec("rm -rf -- " + remote);
const remoteDirectory = (client, run) =>
  pipe(
    client,
    callProp("exec", "mktemp -d /tmp/gruops.XXXXXXXXXX"),
    get("stdout"),
    callProp("trim"),
    tap((path) => assert.match(path, /^\/tmp\/gruops\.[A-Za-z0-9]{10}$/)),
    tryCatch(run, undefined, cleanup(client))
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
export const withRemote = (host, run) =>
  pipe(
    host,
    connectHost,
    tryCatch(
      (client) =>
        localDirectory((local) =>
          remoteDirectory(client, (remote) =>
            pipe(
              host,
              get("sudo"),
              switchCase(Boolean, "sudo -n sh", "sh"),
              (shell) => ({ local, remote, client, shell }),
              transport,
              run
            )
          )
        ),
      undefined,
      callProp("close")
    )
  );
