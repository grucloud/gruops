import { execFile } from "node:child_process";
import { withRemote } from "./remote.js";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import {
  pipe,
  applyTo,
  objOf,
  map,
  tap,
  tryCatch,
  get,
  isEmpty,
  isFunction,
  when,
  isString,
  pluck,
  eq,
  switchCase,
  identity,
  not,
  callProp,
  noop,
  uniq,
  size,
  all,
} from "riocuru";
import { directory, file, command } from "./tasks.js";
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
  when(isString, objOf("host")),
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

const localExecute = ({ command, input }) =>
  pipe(
    // eslint-disable-next-line riocuru/prefer-all -- all would await job, whose child is used first
    () => ({ job: exec("sh", command) }),
    tap(({ job }) => {
      job.child.stdin.on("error", noop);
      job.child.stdin.end(input);
    }),
    get("job")
  )();
const local = {
  shell: pipe((input) => ({ command: ["-s"], input }), localExecute),
  upload: pipe(
    ({ script, input }) => ({ command: ["-c", script], input }),
    localExecute
  ),
};

const scriptFor =
  (check) =>
  ({ probe, apply }) =>
    `set -eu
${probe}
${pipe(check, switchCase(identity, "", `(\n${apply}\n) >&2`))}
printf changed
`;

const runTask =
  ({ host, check, shell, upload }) =>
  (task) =>
    pipe(
      task,
      tryCatch(
        pipe(
          switchCase(
            get("perform"),
            ({ perform }) =>
              perform({
                shell,
                upload,
                check,
              }),
            pipe(scriptFor(check), shell)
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

const runTasks = (host, tasks, check) => (transport) =>
  pipe(tasks, map.series(runTask({ host, check, ...transport })));
const runOnHost = (tasks, check) => (host) =>
  pipe(
    host,
    switchCase(
      eq(get("host"), "local"),
      () => pipe(local, runTasks(host, tasks, check)),
      pipe(all({ host, run: () => runTasks(host, tasks, check) }), withRemote)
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
      map.pool(concurrency, runOnHost(tasks, override ?? check)),
      callProp("flat")
    );

export const run = ({ check } = {}) =>
  pipe(
    when(isFunction, applyTo(operations)),
    tap((play) =>
      assert(
        Array.isArray(play?.tasks),
        "Expected a playbook with a tasks array"
      )
    ),
    runHosts({ check })
  );
