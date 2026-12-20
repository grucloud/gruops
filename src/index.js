import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import {
  pipe,
  map,
  tap,
  tryCatch,
  get,
  isEmpty,
  isFunction,
  when,
  isString,
  pluck,
  prepend,
  eq,
  switchCase,
  identity,
  not,
  callProp,
  noop,
  uniq,
  size,
} from "riocuru";
import { quote, directory, file, command } from "./tasks.js";
import { httpCheck } from "./http.js";
import { copy, systemd } from "./deploy.js";
export { directory, file, command, copy, systemd, httpCheck };

const operations = Object.freeze({
  directory,
  file,
  command,
  copy,
  systemd,
  httpCheck,
});

const exec = promisify(execFile);
const normalizeHost = pipe(
  when(isString, (host) => ({ host })),
  tap(({ host, sudo = false }) => {
    assert.match(host, /^(?:[\w.][\w.-]*@)?[\w][\w.:-]*$/, "Invalid SSH host");
    assert([true, false].includes(sudo), "sudo must be boolean");
  }),
  tap.if(not(eq(get("sshConfig"), undefined)), ({ sshConfig }) =>
    assert.match(sshConfig, /^[^\0\r\n]+$/, "Invalid SSH config path")
  ),
  tap.if(eq(get("host"), "local"), ({ sshConfig, sudo }) => {
    assert.equal(sshConfig, undefined, "sshConfig requires a remote host");
    assert(!sudo, "sudo requires a remote host");
  })
);

const configArgs = switchCase(
  Boolean,
  pipe(
    when(callProp("startsWith", "~/"), (path) => homedir() + path.slice(1)),
    (path) => ["-F", path]
  ),
  []
);

const start = ({ host, command }) =>
  pipe(
    host,
    switchCase(
      eq(get("host"), "local"),
      () => ({ job: exec("sh", ["-c", command]) }),
      ({ host: destination, sshConfig, sudo }) => ({
        job: exec("ssh", [
          "-T",
          "-o",
          "BatchMode=yes",
          "-o",
          "ConnectTimeout=10",
          ...configArgs(sshConfig),
          destination,
          pipe(
            command,
            when(() => sudo, prepend("sudo -n "))
          ),
        ]),
      })
    )
  );

const execute = ({ host, command, input }) =>
  pipe(
    { host, command },
    start,
    tap(({ job }) => {
      job.child.stdin.on("error", noop);
      job.child.stdin.end(input);
    }),
    get("job")
  );

const shellFor = (host) => (script) =>
  execute({ host, command: "sh -s", input: script });
const uploadFor =
  (host) =>
  ({ script, input }) =>
    execute({ host, command: `sh -c ${quote(script)}`, input });

const scriptFor =
  (check) =>
  ({ probe, apply }) =>
    `set -eu
${probe}
${pipe(check, switchCase(identity, "", `(\n${apply}\n) >&2`))}
printf changed
`;

const runTask =
  ({ host, check }) =>
  (task) =>
    pipe(
      task,
      tryCatch(
        pipe(
          switchCase(
            get("perform"),
            ({ perform }) =>
              perform({
                shell: shellFor(host),
                upload: uploadFor(host),
                check,
              }),
            pipe(scriptFor(check), shellFor(host))
          ),
          switchCase(pipe(get("stdout"), isEmpty), "ok", () =>
            pipe(check, switchCase(identity, "planned", "changed"))
          ),
          (status) => ({ host: host.host, name: task.name, status })
        ),
        (error) =>
          Promise.reject(
            new Error(`${host.host}: ${task.name}: ${error.message}`, {
              cause: error,
            })
          )
      )
    );

const runHosts =
  ({ check: override }) =>
  ({ hosts = ["local"], tasks, check = false, concurrency = 4 }) =>
    pipe(
      hosts,
      tap((list) => assert(Array.isArray(list), "Provide hosts")),
      tap((list) => assert(!isEmpty(list), "Provide hosts")),
      map(normalizeHost),
      tap((list) =>
        assert.equal(
          size(list),
          pipe(list, pluck("host"), uniq, size),
          "Duplicate host"
        )
      ),
      map.pool(concurrency, (host) =>
        pipe(tasks, map.series(runTask({ host, check: override ?? check })))
      ),
      callProp("flat")
    );

export const run = ({ check } = {}) =>
  pipe(
    when(isFunction, (factory) => factory(operations)),
    tap((play) =>
      assert(
        Array.isArray(play?.tasks),
        "Expected a playbook with a tasks array"
      )
    ),
    runHosts({ check })
  );
