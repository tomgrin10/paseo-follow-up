import { ENV_PREFIX, LEGACY_ENV_PREFIX } from "../../shared/legacy";
/**
 * hook-tests-start-from-a-clean-env: the environment a test gives a spawned agent hook or stdio bridge. It is
 * process.env without any Follow-up or Paseo variable (ENV_PREFIX, the legacy LEGACY_ENV_PREFIX, PASEO_*), then the test's own.
 * A test that spread process.env passed in CI but failed when run from an agent's shell. The hook read that agent's
 * FOLLOW_UP_SYSTEM_PROMPT, FOLLOW_UP_BACKGROUND_WORK or PASEO_HOME, or a FOLLOW_UP_HOOK_IMPORT=1 that another test in
 * the same process had set, and then did nothing. tests/hook-env.test.ts keeps every hook and bridge spawn on this.
 */

export const AGENT_ENV = new RegExp(`^(?:${ENV_PREFIX}|${LEGACY_ENV_PREFIX}|PASEO_)`);
export function hookEnv(own: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!AGENT_ENV.test(key)) env[key] = value;
  return { ...env, ...own };
}
