import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("node:fs/promises");
vi.mock("node:os");

// Import after mocking
import {
  CredentialsLockError,
  resolveEnvironment,
  readCredentials,
  readCredentialsOrThrow,
  writeCredentials,
  clearCredentials,
  credentialsFilePath,
} from "./credentials.js";

const mockHomedir = "/mock/home";
const credentialsPath = path.join(mockHomedir, ".sapiom", "credentials.json");

const sampleCredentials = {
  apiKey: "sk-test-key",
  tenantId: "tenant-123",
  organizationName: "Test Org",
  apiKeyId: "key-456",
};

const sampleFile = {
  currentEnvironment: "production",
  environments: {
    production: {
      appURL: "https://app.sapiom.ai",
      apiURL: "https://api.sapiom.ai",
      credentials: sampleCredentials,
    },
    staging: {
      appURL: "https://staging.app.sapiom.ai",
      apiURL: "https://staging.api.sapiom.ai",
      services: { prelude: "https://staging.prelude.sapiom.ai" },
    },
  },
};

beforeEach(() => {
  vi.mocked(os.homedir).mockReturnValue(mockHomedir);
  vi.mocked(fs.readFile).mockRejectedValue(
    Object.assign(new Error("credentials file not found"), { code: "ENOENT" }),
  );
  vi.mocked(fs.writeFile).mockResolvedValue();
  vi.mocked(fs.mkdir).mockResolvedValue(undefined);
  vi.mocked(fs.chmod).mockResolvedValue();
});

it("exposes the shared credential-store path", () => {
  expect(credentialsFilePath()).toBe(credentialsPath);
});

afterEach(() => {
  // Vitest 4's restoreAllMocks only restores vi.spyOn spies; reset module
  // mocks too to prevent call history from leaking between tests.
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("resolveEnvironment", () => {
  it("should return production defaults when no file exists", async () => {
    const env = await resolveEnvironment();
    expect(env).toEqual({
      name: "production",
      appURL: "https://app.sapiom.ai",
      apiURL: "https://api.sapiom.ai",
      services: {},
      credentials: null,
    });
  });

  it("should return environment from file when it exists", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    const env = await resolveEnvironment();
    expect(env).toEqual({
      name: "production",
      appURL: "https://app.sapiom.ai",
      apiURL: "https://api.sapiom.ai",
      services: {},
      credentials: sampleCredentials,
    });
  });

  it("should resolve staging from the built-in preset without a file", async () => {
    const env = await resolveEnvironment("staging");
    expect(env).toEqual({
      name: "staging",
      appURL: "https://app.sapiom.dev",
      apiURL: "https://api.sapiom.dev",
      services: {},
      credentials: null,
    });
  });

  it("should treat 'dev' as an alias for staging", async () => {
    const env = await resolveEnvironment("dev");
    expect(env.name).toBe("staging");
    expect(env.apiURL).toBe("https://api.sapiom.dev");
  });

  it("should treat 'prod' as an alias for production", async () => {
    const env = await resolveEnvironment("prod");
    expect(env.name).toBe("production");
    expect(env.apiURL).toBe("https://api.sapiom.ai");
  });

  it("should use env override over file's currentEnvironment", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    // sampleFile defines a staging env with *.sapiom.ai URLs, so the file entry
    // takes precedence over the built-in *.sapiom.dev preset.
    const env = await resolveEnvironment("staging");
    expect(env.name).toBe("staging");
    expect(env.appURL).toBe("https://staging.app.sapiom.ai");
    expect(env.services).toEqual({
      prelude: "https://staging.prelude.sapiom.ai",
    });
    expect(env.credentials).toBeNull();
  });

  it("should use file's currentEnvironment when no override", async () => {
    const file = {
      currentEnvironment: "staging",
      environments: sampleFile.environments,
    };
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(file));

    const env = await resolveEnvironment();
    expect(env.name).toBe("staging");
  });

  it("should throw for unknown custom environment without file", async () => {
    await expect(resolveEnvironment("custom")).rejects.toThrow(
      'Unknown environment "custom"',
    );
  });

  it("should throw for unknown environment not in file", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await expect(resolveEnvironment("nonexistent")).rejects.toThrow(
      'Unknown environment "nonexistent"',
    );
  });

  it("should return null credentials when env has no credentials", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    const env = await resolveEnvironment("staging");
    expect(env.credentials).toBeNull();
  });
});

describe("readCredentials", () => {
  it("exposes only API key credentials from older files without rewriting them", async () => {
    const file = structuredClone(sampleFile);
    Object.assign(file.environments.production.credentials, {
      delegatedTokens: { accessToken: "unused", refreshToken: "unused" },
    });
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(file));

    expect((await resolveEnvironment()).credentials).toEqual(sampleCredentials);
    expect(await readCredentials("production")).toEqual(sampleCredentials);
    expect(await readCredentialsOrThrow("production")).toEqual(
      sampleCredentials,
    );
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("should return credentials when they exist", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    const creds = await readCredentials("production");
    expect(creds).toEqual(sampleCredentials);
  });

  it("should return null when no file exists", async () => {
    const creds = await readCredentials("production");
    expect(creds).toBeNull();
  });

  it("should return null when environment has no credentials", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    const creds = await readCredentials("staging");
    expect(creds).toBeNull();
  });

  it("should return null for nonexistent environment", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    const creds = await readCredentials("nonexistent");
    expect(creds).toBeNull();
  });

  it("should remain forgiving when the file is malformed", async () => {
    vi.mocked(fs.readFile).mockResolvedValue("{not-json");

    await expect(readCredentials("production")).resolves.toBeNull();
  });
});

describe("readCredentialsOrThrow", () => {
  it("returns credentials when the store is valid", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await expect(readCredentialsOrThrow("production")).resolves.toEqual(
      sampleCredentials,
    );
  });

  it("returns null when the credentials file does not exist", async () => {
    await expect(readCredentialsOrThrow("production")).resolves.toBeNull();
  });

  it("returns null when the selected environment has no credential", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await expect(readCredentialsOrThrow("staging")).resolves.toBeNull();
  });

  it("throws when the credentials file contains malformed JSON", async () => {
    vi.mocked(fs.readFile).mockResolvedValue("{not-json");

    await expect(readCredentialsOrThrow("production")).rejects.toBeInstanceOf(
      SyntaxError,
    );
  });

  it("throws when the credentials file cannot be read", async () => {
    const error = Object.assign(new Error("permission denied"), {
      code: "EACCES",
    });
    vi.mocked(fs.readFile).mockRejectedValue(error);

    await expect(readCredentialsOrThrow("production")).rejects.toBe(error);
  });
});

describe("writeCredentials", () => {
  it("should create new file when none exists", async () => {
    await writeCredentials(
      "production",
      "https://app.sapiom.ai",
      "https://api.sapiom.ai",
      sampleCredentials,
    );

    expect(fs.mkdir).toHaveBeenCalledWith(path.join(mockHomedir, ".sapiom"), {
      recursive: true,
      mode: 0o700,
    });
    expect(fs.writeFile).toHaveBeenCalledWith(
      credentialsPath,
      expect.any(String),
      { mode: 0o600 },
    );

    const written = JSON.parse(
      vi.mocked(fs.writeFile).mock.calls[0][1] as string,
    );
    expect(written.currentEnvironment).toBe("production");
    expect(written.environments.production.credentials).toEqual(
      sampleCredentials,
    );
  });

  it("locks down a pre-existing dir and file before and after writing the key", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await writeCredentials(
      "production",
      "https://app.sapiom.ai",
      "https://api.sapiom.ai",
      sampleCredentials,
    );

    const chmod = vi.mocked(fs.chmod);
    expect(chmod).toHaveBeenCalledWith(path.join(mockHomedir, ".sapiom"), 0o700);
    const fileChmods = chmod.mock.calls
      .map((call, i) => ({ call, order: chmod.mock.invocationCallOrder[i] }))
      .filter(({ call }) => call[0] === credentialsPath);
    expect(fileChmods.map(({ call }) => call[1])).toEqual([0o600, 0o600]);
    const writeOrder = vi.mocked(fs.writeFile).mock.invocationCallOrder[0];
    expect(fileChmods[0].order).toBeLessThan(writeOrder);
    expect(fileChmods[1].order).toBeGreaterThan(writeOrder);
  });

  it("still writes when there is no file to chmod yet", async () => {
    vi.mocked(fs.chmod).mockImplementation(async (target) => {
      if (target === credentialsPath && !vi.mocked(fs.writeFile).mock.calls.length) {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      }
    });

    await writeCredentials(
      "production",
      "https://app.sapiom.ai",
      "https://api.sapiom.ai",
      sampleCredentials,
    );

    expect(fs.writeFile).toHaveBeenCalledTimes(1);
    expect(fs.chmod).toHaveBeenLastCalledWith(credentialsPath, 0o600);
  });

  it("fails rather than leave the key at an unknown mode when chmod is refused", async () => {
    vi.mocked(fs.chmod).mockRejectedValue(
      Object.assign(new Error("refused"), { code: "EPERM" }),
    );

    await expect(
      writeCredentials(
        "production",
        "https://app.sapiom.ai",
        "https://api.sapiom.ai",
        sampleCredentials,
      ),
    ).rejects.toThrow("refused");
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("reports a refused post-write chmod as saved but not locked down", async () => {
    vi.mocked(fs.chmod).mockImplementation(async (target) => {
      if (target === credentialsPath && vi.mocked(fs.writeFile).mock.calls.length > 0) {
        throw Object.assign(new Error("refused"), { code: "EPERM" });
      }
    });

    const write = writeCredentials(
      "production",
      "https://app.sapiom.ai",
      "https://api.sapiom.ai",
      sampleCredentials,
    );
    await expect(write).rejects.toBeInstanceOf(CredentialsLockError);
    await expect(write).rejects.toThrow(/were saved.*refused/);
    expect(fs.writeFile).toHaveBeenCalledTimes(1);
  });

  it("writes only API key credentials and preserves other environments", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    const newCreds = { ...sampleCredentials, apiKey: "sk-new-key" };
    const entry = { ...newCreds, delegatedTokens: { accessToken: "unused" } };
    await writeCredentials(
      "staging",
      "https://staging.app.sapiom.ai",
      "https://staging.api.sapiom.ai",
      entry,
    );

    const written = JSON.parse(
      vi.mocked(fs.writeFile).mock.calls[0][1] as string,
    );
    // Production should be preserved
    expect(written.environments.production.credentials).toEqual(
      sampleCredentials,
    );
    // Staging should have new credentials
    expect(written.environments.staging.credentials).toEqual(newCreds);
    // Current environment updated
    expect(written.currentEnvironment).toBe("staging");
  });

  it("should preserve existing services when updating credentials", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await writeCredentials(
      "staging",
      "https://staging.app.sapiom.ai",
      "https://staging.api.sapiom.ai",
      sampleCredentials,
    );

    const written = JSON.parse(
      vi.mocked(fs.writeFile).mock.calls[0][1] as string,
    );
    expect(written.environments.staging.services).toEqual({
      prelude: "https://staging.prelude.sapiom.ai",
    });
  });

  it("should write file with secure permissions", async () => {
    await writeCredentials(
      "production",
      "https://app.sapiom.ai",
      "https://api.sapiom.ai",
      sampleCredentials,
    );

    expect(fs.mkdir).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ mode: 0o700 }),
    );
    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ mode: 0o600 }),
    );
  });
});

describe("clearCredentials", () => {
  it("should remove credentials from environment", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await clearCredentials("production");

    const written = JSON.parse(
      vi.mocked(fs.writeFile).mock.calls[0][1] as string,
    );
    expect(written.environments.production.credentials).toBeUndefined();
    // Other env data preserved
    expect(written.environments.production.appURL).toBe(
      "https://app.sapiom.ai",
    );
  });

  it("still removes the key when chmod is refused", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));
    vi.mocked(fs.chmod).mockRejectedValue(
      Object.assign(new Error("refused"), { code: "EPERM" }),
    );

    await expect(clearCredentials("production")).resolves.toBeUndefined();
    const written = JSON.parse(
      vi.mocked(fs.writeFile).mock.calls[0][1] as string,
    );
    expect(written.environments.production.credentials).toBeUndefined();
  });

  it("should no-op when no file exists", async () => {
    await clearCredentials("production");
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("should no-op when environment has no credentials", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await clearCredentials("staging");
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("should no-op for nonexistent environment", async () => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(sampleFile));

    await clearCredentials("nonexistent");
    expect(fs.writeFile).not.toHaveBeenCalled();
  });
});

describe("a store written only by the CLI (no `environments` map)", () => {
  const cliStore = { profiles: { default: { apiKey: "sk-cli" } } };

  beforeEach(() => {
    vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(cliStore));
  });

  it("resolves the built-in preset instead of throwing", async () => {
    const env = await resolveEnvironment();
    expect(env.name).toBe("production");
    expect(env.credentials).toBeNull();
  });

  it("reads no credential without throwing", async () => {
    await expect(readCredentialsOrThrow("production")).resolves.toBeNull();
  });

  it("writes the environment and keeps the CLI's profiles", async () => {
    await writeCredentials(
      "production",
      "https://app.sapiom.ai",
      "https://api.sapiom.ai",
      sampleCredentials,
    );

    const written = JSON.parse(
      vi.mocked(fs.writeFile).mock.calls[0][1] as string,
    );
    expect(written.profiles).toEqual(cliStore.profiles);
    expect(written.environments.production.credentials).toEqual(
      sampleCredentials,
    );
  });

  it("clears nothing without throwing", async () => {
    await expect(clearCredentials("production")).resolves.toBeUndefined();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });
});
