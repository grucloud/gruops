import { readFile } from "node:fs/promises";

export const readWithEncoding = (encoding) => (path) =>
  readFile(path, encoding);
