import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipe, tap } from "riocuru";

const joinPath = (name) => (base) => join(base, name);

export const temp = (t) =>
  pipe(
    tmpdir(),
    joinPath("gruops-"),
    mkdtemp,
    tap((root) => t.after(() => rm(root, { recursive: true, force: true })))
  );
