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
