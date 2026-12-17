import { existsSync, readdirSync } from "node:fs";

import { AgentOperationError } from "./errors.js";

/** Scaffolding and cloning may only populate a new or empty directory. */
export function assertEmptyTarget(targetDir: string): void {
  if (existsSync(targetDir) && readdirSync(targetDir).length > 0) {
    throw new AgentOperationError({
      code: "DIR_NOT_EMPTY",
      message: `Target directory '${targetDir}' already exists and is not empty.`,
    });
  }
}
