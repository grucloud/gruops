import { directory, file, command } from "gruops";
import { homedir } from "node:os";

const root = `${homedir()}/.gruops-demo`;
export default {
  hosts: ["local"],
  tasks: [
    directory(root),
    file(`${root}/message`, "Hello from GruOps!\n"),
    command('date -u > "$HOME/.gruops-demo/installed"', {
      creates: `${root}/installed`,
    }),
  ],
};
