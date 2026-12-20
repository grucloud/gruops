import assert from "node:assert/strict";

export const assertMatch = (pattern) => (actual) =>
  assert.match(actual, pattern);
