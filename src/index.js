import { execFile } from "node:child_process";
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
  forEach,
  eq,
  switchCase,
  identity,
  callProp,
  noop,
  uniq,
  size,
} from "riocuru";
import { quote, directory, file, command } from "./tasks.js";
import { copy, systemd } from "./deploy.js";
export { directory, file, command, copy, systemd };

const operations = Object.freeze({ directory, file, command, copy, systemd });

const exec = promisify(execFile);
const validateHost = (host) =>
  assert.match(host, /^(?:[\w.][\w.-]*@)?[\w][\w.:-]*$/, "Invalid SSH host");

const start = ({ host, command }) =>
  pipe(
    host,
    switchCase(
      eq(identity, "local"),
      () => ({ job: exec("sh", ["-c", command]) }),
      (destination) => ({
        job: exec("ssh", [
          "-T",
          "-o",
          "BatchMode=yes",
          "-o",
          "ConnectTimeout=10",
          destination,
          command,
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
          (status) => ({ host, name: task.name, status })
        ),
        (error) =>
          Promise.reject(
            new Error(`${host}: ${task.name}: ${error.message}`, {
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
      tap((list) =>
        assert.equal(size(list), pipe(list, uniq, size), "Duplicate host")
      ),
      tap(forEach(validateHost)),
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
