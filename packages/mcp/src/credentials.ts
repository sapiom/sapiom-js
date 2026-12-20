import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";

const DEFAULT_ENVIRONMENT = "production";

/** Friendly aliases → canonical environment name. */
const ENVIRONMENT_ALIASES: Record<string, string> = {
  prod: "production",
  dev: "staging",
};

/**
 * Built-in environment presets, so the common targets resolve to the right URLs
 * without anyone hand-editing `~/.sapiom/credentials.json`. A matching
 * environment defined in the file always takes precedence over a preset (so a
 * custom override, or one carrying credentials, still wins).
 */
const ENVIRONMENT_PRESETS: Record<string, { appURL: string; apiURL: string }> =
  {
    production: {
      appURL: "https://app.sapiom.ai",
      apiURL: "https://api.sapiom.ai",
    },
    staging: {
      appURL: "https://app.sapiom.dev",
      apiURL: "https://api.sapiom.dev",
    },
  };

function canonicalEnvironmentName(name: string): string {
  return ENVIRONMENT_ALIASES[name] ?? name;
}

export interface CredentialEntry {
  apiKey: string;
  tenantId: string;
  organizationName: string;
  apiKeyId: string;
}

/** Older stores and token responses can carry extra delegated credentials. */
export function apiKeyCredentials(entry: CredentialEntry): CredentialEntry {
  const { apiKey, tenantId, organizationName, apiKeyId } = entry;
  return { apiKey, tenantId, organizationName, apiKeyId };
}

export interface EnvironmentConfig {
  appURL: string;
  apiURL: string;
  services?: Record<string, string>;
  credentials?: CredentialEntry;
}

export interface CredentialsFile {
  currentEnvironment: string;
  environments: Record<string, EnvironmentConfig>;
}

export interface ResolvedEnvironment {
  name: string;
  appURL: string;
  apiURL: string;
  services: Record<string, string>;
  credentials: CredentialEntry | null;
}

/**
 * The per-user Sapiom state directory (`~/.sapiom`). Holds the credential store
 * and, beside it, the last-known-good authoring primer cache
 * (see instructions-fetch.ts).
 */
export function sapiomStateDirPath(): string {
  return path.join(os.homedir(), ".sapiom");
}

/** Absolute path of the credential store shared by the CLI and MCP. */
export function credentialsFilePath(): string {
  return path.join(sapiomStateDirPath(), "credentials.json");
}

function isMissingCredentialsFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

/**
 * Read and parse the shared credential store without hiding failures.
 * A genuinely absent file is a valid signed-out state; every other failure
 * must stay distinguishable so live consumers do not erase a last-known key
 * because of a transient I/O or parse problem.
 */
async function readCredentialsFileOrThrow(): Promise<CredentialsFile | null> {
  try {
    const content = await fs.readFile(credentialsFilePath(), "utf-8");
    return JSON.parse(content) as CredentialsFile;
  } catch (error) {
    if (isMissingCredentialsFile(error)) return null;
    throw error;
  }
}

/** Compatibility reader for existing MCP callers that treat any store
 * failure as signed out. New reconciliation code should use the strict read. */
async function readCredentialsFile(): Promise<CredentialsFile | null> {
  try {
    return await readCredentialsFileOrThrow();
  } catch {
    return null;
  }
}

/**
 * `requireLock: false` is for removing a key: logout is the remedy a lock
 * failure points to, so a refused chmod must not block it.
 */
async function writeCredentialsFile(
  file: CredentialsFile,
  { requireLock = true } = {},
): Promise<void> {
  const filePath = credentialsFilePath();
  const dir = path.dirname(filePath);
  const lockDown = async (target: string, mode: number) => {
    try {
      await fs.chmod(target, mode);
    } catch (error) {
      if (requireLock && !isMissingCredentialsFile(error)) throw error;
    }
  };
  // Creation modes don't apply to an existing dir/file (e.g. one created by
  // hand), so lock both down explicitly, before the key is written and after.
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await lockDown(dir, 0o700);
  await lockDown(filePath, 0o600);
  await fs.writeFile(filePath, JSON.stringify(file, null, 2) + "\n", {
    mode: 0o600,
  });
  try {
    await lockDown(filePath, 0o600);
  } catch (error) {
    throw new CredentialsLockError(filePath, error);
  }
}

/** The key is already on disk here, so callers must not report it as not saved. */
export class CredentialsLockError extends Error {
  constructor(filePath: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`Credentials were saved to ${filePath}, but restricting it to owner-only access failed: ${reason}`);
    this.name = "CredentialsLockError";
  }
}

/**
 * Resolve the active environment configuration.
 *
 * Priority: SAPIOM_ENVIRONMENT env var > file's currentEnvironment > "production".
 * The names `prod` and `dev` are accepted as aliases for `production` and
 * `staging`.
 *
 * Resolution order for the chosen environment:
 *   1. A matching entry in `~/.sapiom/credentials.json` (carries URLs + creds).
 *   2. A built-in preset (`production`, `staging`) — no file edit required.
 *   3. Otherwise throws (a custom environment must be defined in the file).
 */
export async function resolveEnvironment(
  envOverride?: string,
): Promise<ResolvedEnvironment> {
  const file = await readCredentialsFile();
  const name = canonicalEnvironmentName(
    envOverride ?? file?.currentEnvironment ?? DEFAULT_ENVIRONMENT,
  );

  // A matching environment in the file always wins.
  const envConfig = file?.environments?.[name];
  if (envConfig) {
    return {
      name,
      appURL: envConfig.appURL,
      apiURL: envConfig.apiURL,
      services: envConfig.services ?? {},
      credentials: envConfig.credentials
        ? apiKeyCredentials(envConfig.credentials)
        : null,
    };
  }

  // Otherwise fall back to a built-in preset (no creds file needed).
  const preset = ENVIRONMENT_PRESETS[name];
  if (preset) {
    return {
      name,
      appURL: preset.appURL,
      apiURL: preset.apiURL,
      services: {},
      credentials: null,
    };
  }

  throw new Error(
    `Unknown environment "${name}". Define it in ~/.sapiom/credentials.json:\n` +
      JSON.stringify(
        {
          currentEnvironment: name,
          environments: {
            [name]: {
              appURL: "http://localhost:2999",
              apiURL: "http://localhost:3000",
              services: {
                prelude: "http://localhost:3002",
              },
            },
          },
        },
        null,
        2,
      ),
  );
}

export async function readCredentials(
  envName: string,
): Promise<CredentialEntry | null> {
  try {
    return await readCredentialsOrThrow(envName);
  } catch {
    return null;
  }
}

/**
 * Read one environment's cached credential while preserving the difference
 * between a confirmed absence and a store failure.
 *
 * Returns `null` for a missing file or missing credential. Permission, I/O,
 * and JSON parsing failures are allowed to throw.
 */
export async function readCredentialsOrThrow(
  envName: string,
): Promise<CredentialEntry | null> {
  const file = await readCredentialsFileOrThrow();
  const entry = file?.environments?.[envName]?.credentials;
  return entry ? apiKeyCredentials(entry) : null;
}

export async function writeCredentials(
  envName: string,
  appURL: string,
  apiURL: string,
  entry: CredentialEntry,
): Promise<void> {
  const existing = (await readCredentialsFile()) ?? {
    currentEnvironment: envName,
    environments: {},
  };

  // The CLI shares this file and writes only `profiles`, so the map can be absent.
  existing.environments ??= {};
  existing.currentEnvironment = envName;
  existing.environments[envName] = {
    ...existing.environments[envName],
    appURL,
    apiURL,
    credentials: apiKeyCredentials(entry),
  };

  await writeCredentialsFile(existing);
}

export async function clearCredentials(envName: string): Promise<void> {
  const existing = await readCredentialsFile();
  if (!existing?.environments?.[envName]?.credentials) return;

  delete existing.environments[envName].credentials;

  await writeCredentialsFile(existing, { requireLock: false });
}
