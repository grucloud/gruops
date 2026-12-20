import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { homedir } from "node:os";
import { readWithEncoding } from "./files.js";
import { client } from "@grucloud/ssh";
import {
  pipe,
  objOf,
  prepend,
  tap,
  callProp,
  get,
  when,
  tryCatch,
  eq,
  identity,
  switchCase,
  assign,
  all,
  reduce,
  filter,
  map,
  includes,
  or,
  and,
  first,
} from "riocuru";

const expand = when(
  callProp("startsWith", "~/"),
  (path) => homedir() + path.slice(1)
);

const readText = pipe(expand, readWithEncoding("utf8"));

const optional = tryCatch(
  readText,
  switchCase(eq(get("code"), "ENOENT"), "", (error) => Promise.reject(error))
);

const readUInt32BE = (bytes) => (offset) => bytes.readUInt32BE(offset);

// Native createPrivateKey accepts PKCS#8. Lima uses the single-key,
// unencrypted OpenSSH Ed25519 container instead.
const readField = ({ bytes, cursor }) =>
  pipe(cursor, get("offset"), (start) =>
    pipe(
      start,
      readUInt32BE(bytes),
      tap((length) => {
        cursor.offset += 4 + length;
        assert(cursor.offset <= bytes.length, "Truncated OpenSSH identity");
      }),
      () => bytes.subarray(start + 4, cursor.offset)
    )
  );

const keyFields = (bytes, cursor) => () => readField({ bytes, cursor });

const privateBlock = pipe(
  tap((bytes) =>
    assert(
      bytes.subarray(0, 15).equals(Buffer.from("openssh-key-v1\0")),
      "Invalid OpenSSH identity"
    )
  ),
  (bytes) => ({ bytes, cursor: { offset: 15 } }),
  assign({ next: ({ bytes, cursor }) => keyFields(bytes, cursor) }),
  tap(({ bytes, cursor, next }) => {
    assert.equal(
      next().toString(),
      "none",
      "Use an SSH agent for encrypted keys"
    );
    assert.equal(next().toString(), "none");
    next(); // KDF options
    assert.equal(bytes.readUInt32BE(cursor.offset), 1);
    cursor.offset += 4;
    next(); // Public key
  }),
  ({ next }) => next()
);

const openSshKey = pipe(
  callProp("replace", /-----[^-]+-----/g, ""),
  (value) => Buffer.from(value, "base64"),
  privateBlock,
  tap((bytes) => assert.equal(bytes.readUInt32BE(0), bytes.readUInt32BE(4))),
  (bytes) => keyFields(bytes, { offset: 8 }),
  tap((next) => assert.equal(next().toString(), "ssh-ed25519")),
  (next) => ({ publicKey: next(), secret: next() }),
  tap(({ publicKey, secret }) => {
    assert.equal(publicKey.length, 32);
    assert.equal(secret.length, 64);
  }),
  ({ publicKey, secret }) => ({
    format: "jwk",
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: publicKey.toString("base64url"),
      d: secret.toString("base64url", 0, 32),
    },
  }),
  createPrivateKey
);

const parseIdentity = pipe(
  switchCase(
    callProp("includes", "BEGIN OPENSSH PRIVATE KEY"),
    openSshKey,
    createPrivateKey
  ),
  tap((key) =>
    assert.equal(key.asymmetricKeyType, "ed25519", "Expected Ed25519 identity")
  ),
  all({ privateKey: identity, publicKey: createPublicKey })
);

const lines = pipe(
  callProp("split", /\r?\n/),
  map(callProp("trim")),
  filter((line) => /^[^#]/.test(line))
);

const directive = pipe(
  callProp("match", /^(\w+)[\s=]+(?:"([^"]*)"|([^#]*))/),
  ([, key, quoted, value]) => ({
    key: key.toLowerCase(),
    value: quoted ?? value.trim(),
  })
);

const section = (alias) =>
  reduce(
    (state, { key, value }) =>
      pipe(
        state,
        tap(
          switchCase(
            () => Object.is(key, "host"),
            (s) => {
              s.active = pipe(
                value,
                callProp("split", /\s+/),
                or(includes(alias), includes("*"))
              );
            },
            () => Object.is(key, "match"),
            (s) => {
              s.active = false;
            },
            get("active"),
            (s) => {
              s.settings[key] ??= value;
            },
            undefined
          )
        )
      ),
    { settings: {}, active: true }
  );

const config = ({ alias, sshConfig }) =>
  pipe(
    sshConfig,
    switchCase(
      Boolean,
      readText,
      pipe(() => "~/.ssh/config", optional)
    ),
    lines,
    map(directive),
    section(alias),
    get("settings")
  );

const fingerprint = pipe(
  (value) => Buffer.from(value, "base64"),
  (key) => createHash("sha256").update(key).digest("base64"),
  callProp("replace", /=+$/, ""),
  prepend("SHA256:")
);

const trustedKeys = ({ hostname, port, settings }) =>
  pipe(
    port,
    switchCase(eq(identity, 22), hostname, () => `[${hostname}]:${port}`),
    (name) =>
      pipe(
        settings,
        get("userknownhostsfile", "~/.ssh/known_hosts"),
        readText,
        lines,
        map(callProp("split", /\s+/)),
        filter(
          and(
            eq(get(1), "ssh-ed25519"),
            pipe(
              first,
              callProp("split", ","),
              includes(settings.hostkeyalias ?? name)
            )
          )
        ),
        map(pipe(get(2), fingerprint)),
        tap((keys) =>
          assert(keys.length, "No trusted Ed25519 host key for " + name)
        ),
        (keys) => (observed) => keys.includes(observed)
      )
  );

const credentials = ({ options, settings }) =>
  pipe(
    options,
    switchCase(
      or(get("identity"), get("password"), get("agent")),
      () => ({}),
      () => Boolean(settings.identityfile),
      () =>
        pipe(
          settings,
          get("identityfile"),
          readText,
          parseIdentity,
          objOf("identity")
        ),
      () => Boolean(process.env.SSH_AUTH_SOCK),
      () => ({ agent: process.env.SSH_AUTH_SOCK }),
      () =>
        pipe("~/.ssh/id_ed25519", readText, parseIdentity, objOf("identity"))
    )
  );

const destination = ({ host, sshConfig, ...options }) =>
  pipe(host, callProp("match", /^(?:(.+)@)?([^@]+)$/), ([, user, alias]) => ({
    alias,
    user,
    sshConfig,
    options,
  }));

const connectHost = pipe(
  destination,
  assign({ settings: config }),
  assign({
    hostname: ({ alias, settings, options }) =>
      options.hostname ?? settings.hostname ?? alias,
    port: ({ options, settings }) =>
      Number(options.port ?? settings.port ?? 22),
  }),
  assign({
    credentials,
    verifyHost: switchCase(
      or(get("options.hostFingerprint"), get("options.verifyHost")),
      get("options.verifyHost"),
      trustedKeys
    ),
  }),
  ({ hostname, port, user, settings, options, credentials, verifyHost }) => ({
    ...options,
    ...credentials,
    hostname,
    port,
    verifyHost,
    username: user ?? options.username ?? settings.user,
  }),
  client
);

const upload =
  (session) =>
  ({ from, to }) =>
    pipe(session, callProp("putFile", { from, to }));

const execute = (session) => (command) =>
  pipe(session, callProp("exec", command));

const download =
  (session) =>
  ({ from, to }) =>
    pipe(session, callProp("getFile", { from, to }));

// Bind operations once and close the connection after the entire host run.
export const withClient = ({ options, run }) =>
  pipe(
    options,
    connectHost,
    tryCatch(
      pipe(all({ upload, execute, download }), run),
      undefined,
      callProp("close")
    )
  );
