import { createHash } from "node:crypto";
import { chmod, mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";

export type PlaceOutcome =
  | { kind: "placed"; orderRef?: string }
  | { kind: "failed"; reason: string }
  | { kind: "ambiguous"; reason: string };

type RecentOrder = { ref: string; text: string };

export interface PlaceOrderOnceInput {
  transactionId: string;
  journalDir: string;
  submit(): Promise<void>;
  readOutcome(): Promise<PlaceOutcome>;
  recentOrders(): Promise<RecentOrder[]>;
  humanConfirmedRetry?: boolean;
}

export type PlaceOrderOnceResult =
  | { kind: "placed"; orderRef?: string }
  | {
      kind: "stopped_for_human";
      reason: "previous_attempt" | "ambiguous" | "failed";
      orders: RecentOrder[];
      historyUnavailable?: true;
    };

function alreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "EEXIST";
}

/** Keep this journal across runs. Deleting it removes the duplicate-order guard. */
export async function placeOrderOnce(
  input: PlaceOrderOnceInput,
): Promise<PlaceOrderOnceResult> {
  const { transactionId, journalDir } = input;
  if (!transactionId) throw new Error("transactionId is required");
  await mkdir(journalDir, { recursive: true, mode: 0o700 });
  await chmod(journalDir, 0o700);
  const key = createHash("sha256").update(transactionId).digest("hex");
  const path = join(journalDir, `${key}.json`);
  const lock = join(journalDir, `${key}.lock`);
  const stop = async (
    reason: "previous_attempt" | "ambiguous" | "failed",
  ): Promise<PlaceOrderOnceResult> => {
    try {
      return {
        kind: "stopped_for_human",
        reason,
        orders: await input.recentOrders(),
      };
    } catch {
      return {
        kind: "stopped_for_human",
        reason,
        orders: [],
        historyUnavailable: true,
      };
    }
  };
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if (alreadyExists(error)) return stop("previous_attempt");
    throw error;
  }
  try {
    let file;
    try {
      file = await open(path, "wx", 0o600);
    } catch (error) {
      if (!alreadyExists(error)) throw error;
      if (input.humanConfirmedRetry !== true) return stop("previous_attempt");
      file = await open(path, "r+");
    }
    try {
      await file.chmod(0o600);
      const startedAt = new Date().toISOString();
      const record = async (outcome?: PlaceOutcome): Promise<void> => {
        const json = JSON.stringify({
          transactionId,
          status: outcome?.kind ?? "submitting",
          startedAt,
          ...(outcome && { finishedAt: new Date().toISOString() }),
          ...(outcome?.kind === "placed" && outcome.orderRef !== undefined
            ? { orderRef: outcome.orderRef }
            : {}),
        });
        await file.write(json, 0, "utf8");
        await file.truncate(Buffer.byteLength(json));
        await file.sync();
      };
      await record();
      const directory = await open(journalDir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      let outcome: PlaceOutcome;
      try {
        await input.submit();
        outcome = await input.readOutcome();
      } catch {
        // A rejected click or page read cannot establish whether an order exists.
        outcome = {
          kind: "ambiguous",
          reason: "Submit or outcome read failed",
        };
      }
      await record(outcome);
      if (outcome.kind === "placed") return outcome;
      return await stop(outcome.kind);
    } finally {
      await file.close();
    }
  } finally {
    // A crash leaves this lock behind. Inspect history before removing it by hand.
    await rm(lock, { recursive: true });
  }
}
