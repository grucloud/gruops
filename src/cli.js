#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  pipe,
  forEach,
  get,
  tryCatch,
  first,
  switchCase,
  size,
  tap,
} from "riocuru";
import assert from "node:assert/strict";
import { run } from "./index.js";

const usage = "Usage: gruops [--check] playbook.js";
const load = pipe(
  get("positionals"),
  tap((args) => assert.equal(size(args), 1, usage)),
  first,
  resolve,
  pathToFileURL,
  (url) => import(url.href),
  get("default")
);
const main = switchCase(
  get("values.help"),
  () => console.log(usage),
  (args) =>
    pipe(
      args,
      load,
      (play) => run({ ...play, check: args.values.check ?? play.check }),
      forEach(({ host, status, name }) =>
        console.log(`${host}  ${status}  ${name}`)
      )
    )
);
tryCatch(
  pipe(
    () =>
      parseArgs({
        allowPositionals: true,
        options: {
          check: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      }),
    main
  ),
  (error) => {
    console.error(error.message);
    process.exitCode = 1;
  }
)();
