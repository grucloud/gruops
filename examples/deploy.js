import assert from "node:assert/strict";
import { systemd } from "gruops";

const { GRUOPS_HOST, GRUOPS_EXECUTABLE } = process.env;
assert(GRUOPS_HOST, "Set GRUOPS_HOST to an SSH destination");
assert(GRUOPS_EXECUTABLE, "Set GRUOPS_EXECUTABLE to the local Linux binary");

export default {
  hosts: [GRUOPS_HOST],
  tasks: [
    systemd({
      name: "myapp",
      executable: GRUOPS_EXECUTABLE,
      unit: new URL("./myapp.service", import.meta.url),
    }),
  ],
};
