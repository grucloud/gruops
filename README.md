# GruOps

Configure local machines and SSH hosts with JavaScript. GruOps uses [Riocuru](https://github.com/grucloud/riocuru) to run tasks in order on each host and process several hosts concurrently.

## Run a standalone playbook

Use Node.js 22 or later on macOS or Linux. Save the following as `playbook.mjs`. GruOps calls the default export once per run and supplies `directory`, `file`, `command`, `copy`, `systemd` and `httpCheck`. Destructure the operations you need. The function can also be async.

```js
import { homedir } from "node:os";

const root = `${homedir()}/.gruops-demo`;
export default ({ directory, file, command }) => ({
  hosts: ["local"],
  tasks: [
    directory(root),
    file({ path: `${root}/message`, content: "Hello from GruOps!\n" }),
    command({
      script: 'date -u > "$HOME/.gruops-demo/installed"',
      creates: `${root}/installed`,
    }),
  ],
});
```

Run these commands in the directory containing the playbook. `npx` fetches the CLI on demand. You can use the built-in operations without cloning the repository, creating a `package.json` or installing GruOps locally. Any third-party modules you import yourself must be available to the playbook.

```sh
npx gruops --check playbook.mjs
npx gruops playbook.mjs
npx gruops playbook.mjs
```

The preview reports three planned changes. The first apply creates a directory, message and timestamp under `~/.gruops-demo`. On the second apply all three tasks should report `ok`.

## Deploy a Linux executable and systemd unit

Build a foreground executable for the target Linux architecture. The example installs it as `/usr/local/bin/myapp` with mode `0755` and installs [myapp.service](examples/myapp.service) as `/etc/systemd/system/myapp.service` with mode `0644`. The unit uses a dynamic unprivileged user and starts at boot.

Save this as `deploy.mjs` beside `myapp.service`. Replace the SSH destination and executable path with your own.

```js
export default ({ systemd }) => ({
  hosts: ["root@web1"],
  tasks: [
    systemd({
      name: "myapp",
      executable: "./dist/myapp-linux-amd64",
      unit: new URL("./myapp.service", import.meta.url),
    }),
  ],
});
```

```sh
npx gruops --check deploy.mjs
npx gruops deploy.mjs
```

The [repository example](examples/deploy.js) reads the destination and executable from `GRUOPS_HOST` and `GRUOPS_EXECUTABLE`.

The SSH account needs permission to write both directories and `/run` and control system services. Use a host with `sudo: true` if the SSH account needs elevated privileges. The target needs systemd, `sha256sum`, `stat`, `chmod` and the standard shell utilities. The binary and unit are read into memory on the controller. Run a single deployment per service at a time.

| Current state | Action |
| --- | --- |
| No installation | Upload both files, reload systemd, enable and start the unit |
| Both files match, service enabled and active | No uploads or service changes |
| Only executable differs | Replace executable and restart |
| Unit differs | Replace unit, run `daemon-reload` and restart |
| Files match but service stopped | Start the service |
| Service disabled | Enable it |

Each transfer compares SHA-256 and mode, sends remote artifacts over SFTP and verifies a temporary file before renaming it. Replacement is atomic per file. A failed deployment does not roll back earlier replacements. Pending markers in `/run` let a subsequent run retry failed activation. The final check uses `systemctl is-active`, which does not test application health.

For a standalone upload, destructure `copy` and use `copy({ source: "./dist/myapp", path: "/usr/local/bin/myapp", mode: "755" })` in the task list. Provide an existing parent directory. The default mode is `"644"`.

## JavaScript API

For use inside an application, install GruOps with `npm install gruops`. Call `run(options)` to create a reusable stage that accepts a playbook. Use `run()` to keep the playbook’s own settings. Existing playbooks that export a plain object with a `tasks` array also work in the CLI and API.

```js
import { run } from "gruops";
import play from "./playbook.mjs";

const preview = run({ check: true });
const results = await preview(play);
```

Each result has a host, task name and status. A matching resource reports `ok`. A difference reports `planned` in check mode or `changed` after a successful apply. Check mode inspects current state without simulating earlier changes. A failed task rejects the run and stops subsequent tasks on that host. Other hosts already in progress may continue. The CLI exits with a nonzero status on failure.

## SSH

Replace the host list with SSH destinations such as `["ops@web1", "ops@web2"]`. Set `concurrency` to limit parallel hosts (default 4). The reserved name `local` runs on the controller and is the default when hosts are omitted.

GruOps opens one [@grucloud/ssh](https://github.com/grucloud/ssh) connection per remote host. It stages scripts and changed artifacts over SFTP in a private temporary directory, runs the scripts over SSH and cleans up afterwards. Preview also stages probe scripts, without installing files. The controller does not invoke the `ssh` or `scp` executables. Enable SFTP on the target. Targets need a POSIX shell and standard utilities including `cmp`, `mktemp`, `mkdir`, `mv` and `rm`. By default, tasks run as the connected user. No agent or Node.js installation is required on SSH targets.

### SSH configuration and sudo

Mix ordinary SSH destinations with per-host options. For example, to run on a Lima Debian VM, save this as `debian.mjs`.

```js
export default ({ command }) => ({
  hosts: [
    {
      host: "lima-debian",
      sshConfig: "~/.lima/debian/ssh.config",
      sudo: true,
    },
  ],
  tasks: [command("test $(id -u) -eq 0")],
});
```

- `sshConfig` selects a configuration file (default `~/.ssh/config`). GruOps recognizes exact `Host` names and `Host *`, `HostName`, `User`, `Port`, `IdentityFile`, `HostKeyAlias` and `UserKnownHostsFile`. Paths support a leading `~/`. Other OpenSSH features such as proxy jumps and includes are unsupported.
- Pin an Ed25519 host key using a plain hostname or `[hostname]:port` entry in `~/.ssh/known_hosts` or the configured file. Hashed entries are unsupported. Alternatively supply a trusted `hostFingerprint` (`SHA256:…`) on the host object.
- Authentication uses an unencrypted Ed25519 identity file, an SSH agent at `SSH_AUTH_SOCK`, or the default `~/.ssh/id_ed25519`. Set `agent` explicitly on a host to use an agent instead of its configured key file.
- `sudo: true` runs probes and installation scripts through `sudo -n`. Temporary SFTP uploads use the login account. Configure passwordless sudo first. A password prompt fails the task. Use only trusted playbooks and SSH configs.
- Each host name must be unique. The local target does not accept an SSH config or privilege escalation.

## Task behavior

- `directory(path)` creates missing parents. Existing directories keep their permissions.
- `file({ path, content, mode, createOnly })` compares UTF-8 content and atomically replaces changed files. Create the parent first. An optional three-digit octal string such as `"640"` sets permissions. Permission-only corrections use `chmod`. Without an explicit mode, new or replaced files use private temporary-file permissions. Replacement uses the connected user or root under sudo.
- `httpCheck({ url, status, retries })` runs a GET using `curl` on the target and expects the exact status (default 200). It retries connection errors and unexpected statuses after one second, with five seconds per attempt. `retries` defaults to zero and counts attempts after the first. A preview reports `planned` without sending a request. Success reports `ok`. Exhausted retries fail the deployment.
- `command({ script, creates })` runs a shell script unless the marker already exists. The script must create its own marker. Without a marker, the command runs on every apply.

Existing playbooks can still use `file(path, content, options)`, `copy(source, path, options)` and `command(script, options)`.

Use absolute paths. File and directory tasks reject a symbolic link at the destination. Use trusted parent directories. Only run trusted playbooks. Importing a JavaScript module executes its top-level code and GruOps calls the playbook function even in check mode. Keep secrets out of commands and error output.

### Initialize configuration and verify a service

`createOnly: true` preserves the contents and permissions of existing regular files. For initial configuration you can supply a string or a function returning text. GruOps calls the function only when applying to a host where the file is missing. A symbolic link or directory at the destination fails the task.

```js
export default ({ file, systemd, httpCheck }) => ({
  hosts: [{ host: "ops@web1", sudo: true }],
  tasks: [
    file({ path: "/etc/myapp.env", content: "PORT=8000\n", mode: "600", createOnly: true }),
    systemd({ name: "myapp", executable: "./myapp", unit: "./myapp.service" }),
    httpCheck({ url: "http://127.0.0.1:8000/health", status: 200, retries: 8 }),
  ],
});
```

The unit should load `EnvironmentFile=/etc/myapp.env`. The check runs on the service host, so the endpoint can stay on loopback.

## Development

This checkout uses `file:../ssh` until the SSH package is published. Keep the SSH checkout next to GruOps and install its dependencies before running GruOps. The public CLI does not include these local changes.

```sh
npm ci --prefix ../ssh
npm ci
npx gruops --check examples/local.js
npm run check
```

`npm run check` runs ESLint with the recommended eslint-plugin-riocuru rules and the Node test suite. Tests use temporary directories and the in-process SSH and SFTP test server. Run `npm pack --dry-run` to check the release contents.

### Live SSH tests on Debian

Run `npm run test:debian` with a running Lima instance named `debian`. The tests use `sshConfig` with Lima’s generated configuration and enable `sudo` only for the systemd deployments. Set `LIMA_HOME` if your Lima instances live outside `~/.lima`.

- The unprivileged test previews and applies file changes in a temporary directory.
- The systemd test requires passwordless `sudo` on the guest. It downloads Debian’s `/usr/bin/sleep` to the controller, then deploys it under a unique name with a temporary systemd unit. It verifies that the service is enabled and running. A second deployment must report `ok` and preserve the process ID, systemd invocation ID and file metadata.
- The update test changes the executable and unit separately. It checks that the service restarts for each change, picks up the new binary or environment variable, and keeps running through previews and unchanged deployments.

The tests remove their temporary files and disable and stop the test service during cleanup. The regular `npm test` suite runs without Lima.

MIT
