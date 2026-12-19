import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileTempDir } from "./support/store-temp-dir";

// global-installs-are-age-gated (invariant 1069, 2026-12-18): verify died in "Install the Paseo CLI" on #1044 and #1046. npm resolved
// ws@8.23.4, published 47 seconds before, and got a 404 for its tarball. The repository's .npmrc sets min-release-age=7,
// but `npm install --global` never reads a project .npmrc, so no global install had an age gate. Every global install in
// a workflow goes through scripts/global-install.sh, which passes the gate on the command line and retries once on a
// registry 404 or 5xx.
const HELPER = resolve("scripts/global-install.sh");
const WORKFLOWS = ".github/workflows";
const workflows = readdirSync(WORKFLOWS).filter(f => /\.ya?ml$/.test(f)).map(name => ({ name, text: readFileSync(join(WORKFLOWS, name), "utf8") }));
/** Each job's id and its body (two-space job ids under `jobs:`). */
const jobs = (yaml: string) => [...(yaml.split(/^jobs:\n/m)[1] ?? "").matchAll(/^  ([\w-]+):\n((?:(?: {4}.*)?\n)*)/gm)].map(([, id, body]) => ({ id: id!, body: body! }));
const code = (line: string) => line.replace(/(^|\s)#.*$/, "");
// npm's own package bundles every dependency (bundleDependencies), so installing it resolves nothing from the registry.
const NPM_SELF = /^npm@\d+\.\d+\.\d+$/;

test("global-installs-are-age-gated: no workflow runs a global npm install outside the helper", () => {
  const raw: string[] = [];
  for (const { name, text } of workflows) {
    text.split("\n").forEach((line, i) => {
      const c = code(line);
      if (!/\bnpm\b/.test(c) || !/(^|\s)(-g|--global|--location[= ]global)(\s|$)/.test(c)) return;
      if (!/\bnpm\s+(?:-\S+\s+)*(install|isntall|i|in|add)\b/.test(c)) return;
      const specs = c.split(/\s+/).filter(w => /^@?[\w./-]+@[\w.^~-]+$/.test(w));
      if (specs.length > 0 && specs.every(s => NPM_SELF.test(s))) return;
      raw.push(`${name}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(raw, [], "global installs that bypass scripts/global-install.sh (no age gate, no retry)");
  const uses = workflows.flatMap(w => [...w.text.matchAll(/global-install\.sh/g)]).length;
  assert.ok(uses >= 6, `the helper is used by every global install (${uses} found)`);
});

test("global-installs-are-age-gated: a job that checks out another revision takes the helper from the workflow's own", () => {
  for (const { name, text } of workflows) {
    for (const job of jobs(text)) {
      if (!job.body.includes(".ci-tools/scripts/global-install.sh")) continue;
      assert.match(job.body, /ref: \$\{\{ github\.workflow_sha \}\}\n\s+path: \.ci-tools\n\s+sparse-checkout: scripts\/global-install\.sh\n/, `${name} ${job.id}: .ci-tools is checked out at the workflow's sha`);
      assert.ok(job.body.indexOf("path: .ci-tools") < job.body.indexOf(".ci-tools/scripts/global-install.sh"), `${name} ${job.id}: checked out before use`);
    }
  }
});

test("global-installs-are-age-gated: the helper's gate is the repository's .npmrc gate", () => {
  const npmrc = readFileSync(".npmrc", "utf8");
  const helper = readFileSync(HELPER, "utf8");
  const key = (text: string, k: string, re: RegExp) => text.match(re)?.[1] ?? assert.fail(`${k} missing`);
  assert.equal(key(helper, "MIN_RELEASE_AGE", /^MIN_RELEASE_AGE=(\d+)$/m), key(npmrc, "min-release-age", /^min-release-age=(\d+)$/m));
  assert.equal(key(helper, "MIN_RELEASE_AGE_EXCLUDE", /^MIN_RELEASE_AGE_EXCLUDE='([^']+)'$/m), key(npmrc, "min-release-age-exclude", /^min-release-age-exclude=(\S+)$/m));
});

// A fake npm on PATH: `--version` prints FAKE_NPM_VERSION; each install records its arguments and fails with the next
// code in FAKE_NPM_FAILS (comma separated, e.g. "E404,E404"), then succeeds.
const dir = fileTempDir("global-install-");
const bin = join(dir, "bin");
spawnSync("mkdir", ["-p", bin]);
writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then echo "\${FAKE_NPM_VERSION:-11.21.3}"; exit 0; fi
n=$(( $(cat "$FAKE_NPM_DIR/count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_NPM_DIR/count"
printf '%s\\n' "$*" >> "$FAKE_NPM_DIR/calls"
IFS=, read -ra fails <<<"\${FAKE_NPM_FAILS:-}"
fail="\${fails[$((n - 1))]:-}"
if [ -n "$fail" ]; then echo "npm error code $fail" >&2; echo "npm error 404 Not Found - GET https://registry.example/pkg.tgz" >&2; exit 1; fi
echo "added 3 packages"
`);
chmodSync(join(bin, "npm"), 0o755);

let run = 0;
function install(args: string[], env: Record<string, string> = {}) {
  const state = join(dir, `run-${++run}`);
  spawnSync("mkdir", ["-p", state]);
  const r = spawnSync("bash", [HELPER, ...args], {
    encoding: "utf8",
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, FAKE_NPM_DIR: state, GLOBAL_INSTALL_RETRY_DELAY_S: "0", ...env },
  });
  const calls = existsSync(join(state, "calls")) ? readFileSync(join(state, "calls"), "utf8").trim().split("\n") : [];
  return { status: r.status, out: r.stdout + r.stderr, calls };
}
const SPECS = ["@getpaseo/cli@0.15.2", "@openai/codex@0.162.1"];

test("global-installs-are-age-gated: the helper installs globally with the age gate on the command line", () => {
  const r = install(SPECS);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.calls.length, 1);
  const args = r.calls[0]!.split(" ");
  assert.equal(args[0], "install");
  assert.ok(args.includes("--global"), r.calls[0]);
  assert.ok(args.includes("--min-release-age=7"), `the age gate: ${r.calls[0]}`);
  assert.ok(args.includes("--min-release-age-exclude=@getpaseo/*"), `Paseo stays exempt: ${r.calls[0]}`);
  for (const s of SPECS) assert.ok(args.includes(s), s);
});

test("global-installs-are-age-gated: a registry 404 or 5xx is retried once", () => {
  for (const fails of ["E404", "E500", "E503"]) {
    const r = install(SPECS, { FAKE_NPM_FAILS: fails });
    assert.equal(r.status, 0, `${fails}: ${r.out}`);
    assert.equal(r.calls.length, 2, `${fails}: one retry`);
    assert.equal(r.calls[1], r.calls[0], "the retry installs the same");
    assert.match(r.out, new RegExp(`::warning::.*${fails}`));
  }
  const twice = install(SPECS, { FAKE_NPM_FAILS: "E404,E404,E404" });
  assert.notEqual(twice.status, 0, "a second 404 fails the step");
  assert.equal(twice.calls.length, 2, "only once");
});

test("global-installs-are-age-gated: any other failure fails at once", () => {
  for (const fails of ["ERESOLVE", "ETARGET", "E401"]) {
    const r = install(SPECS, { FAKE_NPM_FAILS: fails });
    assert.notEqual(r.status, 0, fails);
    assert.equal(r.calls.length, 1, `${fails}: no retry`);
  }
});

test("global-installs-are-age-gated: an npm that would ignore the gate, or no packages, installs nothing", () => {
  const old = install(SPECS, { FAKE_NPM_VERSION: "11.9.4" });
  assert.notEqual(old.status, 0);
  assert.match(old.out, /npm 11\.10 or later/);
  assert.equal(old.calls.length, 0);
  assert.equal(install(SPECS, { FAKE_NPM_VERSION: "11.10.0" }).status, 0);
  const none = install([]);
  assert.equal(none.status, 2);
  assert.equal(none.calls.length, 0);
});
