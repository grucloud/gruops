# GruOps

Configure local machines and SSH hosts with JavaScript. GruOps uses [Riocuru](https://github.com/grucloud/riocuru) to run tasks in order on each host and process several hosts concurrently.

## Try it locally

Use Node.js 22 or later on macOS or Linux. From a checkout, run these commands.

```sh
npm ci
node src/cli.js --check examples/local.js
node src/cli.js examples/local.js
node src/cli.js examples/local.js
```

The first command after installation previews three changes. The next creates a directory, message and timestamp under `~/.gruops-demo`. On the last run all three tasks should report `ok`.

## Write a playbook

Install with `npm install gruops` once published. Save this as `playbook.mjs`.

```js
import { directory, file, command } from "gruops";

export default {
  hosts: ["local"],
  tasks: [
    directory("/tmp/gruops-demo"),
    file("/tmp/gruops-demo/banner", "Welcome!\n"),
    command("date -u > /tmp/gruops-demo/installed", {
      creates: "/tmp/gruops-demo/installed",
    }),
  ],
};
```

```sh
npx gruops --check playbook.mjs
npx gruops playbook.mjs
```

To run from JavaScript, import the playbook and call `run`.

```js
import { run } from "gruops";
import play from "./playbook.mjs";

const results = await run({ ...play, check: true });
```

Each result has a host, task name and status. A matching resource reports `ok`. A difference reports `planned` in check mode or `changed` after a successful apply. Check mode inspects current state without simulating earlier changes. A failed task rejects the run and stops subsequent tasks on that host. Other hosts already in progress may continue. The CLI exits with a nonzero status on failure.

## SSH

Replace the host list with SSH destinations such as `["ops@web1", "ops@web2"]`. Set `concurrency` to limit parallel hosts (default 4). The reserved name `local` runs on the controller and is the default when hosts are omitted.

GruOps uses the system SSH client in batch mode. Configure keys, ports and known hosts with OpenSSH before running. Targets need a POSIX shell and standard utilities including `cmp`, `mktemp`, `mkdir`, `mv` and `rm`. Tasks run as the connected user. No agent or Node.js installation is required on SSH targets.

## Task behavior

- `directory(path)` creates missing parents. Existing directories keep their permissions.
- `file(path, text)` compares exact UTF-8 content and replaces changed files using a temporary file in the same directory. Create the parent first. Replacement uses the current user and private temporary-file permissions. It does not preserve ownership or mode.
- `command(script, { creates })` runs a shell script unless the marker already exists. The script must create its own marker. Without a marker, the command runs on every apply.

Use absolute paths. File and directory tasks reject a symbolic link at the destination. Use trusted parent directories. Only run trusted playbooks. Importing a JavaScript module executes its top-level code even in check mode. Keep secrets out of commands and error output.

## Development

`npm run check` runs ESLint with the recommended eslint-plugin-riocuru rules and the Node test suite. Tests use temporary directories and a local SSH stand-in. Run `npm pack --dry-run` to check the release contents.

MIT
