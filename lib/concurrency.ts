import { Prisma } from "@/lib/generated/prisma/client";
import {
  assertNoConflictingGreens,
  assertValidTransition,
  type SignalColor,
  type SignalPhase,
} from "@/packages/domain/src";
import { publishJunctionUpdate } from "./event-bus";
import {
  findJunctionWithActiveVehicles,
  type JunctionWithVehicles,
} from "./junction-lookup";
import { prisma } from "./prisma";

export class OptimisticLockError extends Error {
  constructor(junctionId: string, version: number) {
    super(
      `Optimistic lock conflict on junction ${junctionId} at version ${version}`
    );
    this.name = "OptimisticLockError";
  }
}

export class JunctionNotFoundError extends Error {
  constructor(idOrCode: string) {
    super(`Junction not found: ${idOrCode}`);
    this.name = "JunctionNotFoundError";
  }
}

export interface JunctionMutationResult<TResult> {
  updates?: Prisma.JunctionUpdateManyMutationInput;
  result: TResult;
  /**
   * When true, skips the version-checked Junction UPDATE (and SSE broadcast),
   * useful for idempotent duplicates or no-op evaluations.
   */
  skipUpdate?: boolean;
}

export interface UpdateJunctionOptions {
  maxRetries?: number;
}

function resolveField<T>(
  patchValue: T | { set?: T } | undefined,
  fallback: T
): T {
  if (patchValue === undefined) return fallback;
  if (
    typeof patchValue === "object" &&
    patchValue !== null &&
    "set" in patchValue &&
    patchValue.set !== undefined
  ) {
    return patchValue.set;
  }
  return patchValue as T;
}

function isRetryablePrismaError(err: unknown): boolean {
  if (err instanceof OptimisticLockError) return true;
  if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    (err.code === "P2034" || err.code === "P2028")
  ) {
    return true;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a junction state mutation inside a PostgreSQL transaction using
 * Optimistic Concurrency Control (CAS on `version`).
 *
 * If another concurrent request increments `version` first, `updateMany` affects
 * 0 rows, throwing `OptimisticLockError` which rolls back ALL writes made inside
 * `mutator` (VehiclePresence, TelemetryEvent, ControllerCommand, AuditLog) before
 * retrying with bounded exponential jitter.
 */
const globalForLocks = globalThis as unknown as {
  junctionLocks?: Map<string, Promise<void>>;
};

function getLockMap(): Map<string, Promise<void>> {
  if (!globalForLocks.junctionLocks) {
    globalForLocks.junctionLocks = new Map();
  }
  return globalForLocks.junctionLocks;
}

async function withPerJunctionLock<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const locks = getLockMap();
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  locks.set(key, tail);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === tail) {
      locks.delete(key);
    }
  }
}

export async function updateJunctionWithRetry<TResult>(
  idOrCode: string,
  mutator: (
    tx: Prisma.TransactionClient,
    junction: JunctionWithVehicles
  ) => Promise<JunctionMutationResult<TResult>>,
  options: UpdateJunctionOptions = {}
): Promise<{ junction: JunctionWithVehicles; result: TResult }> {
  const maxRetries = options.maxRetries ?? 10;

  return withPerJunctionLock(idOrCode, async () => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const outcome = await prisma.$transaction(
        async (tx) => {
          const current = await findJunctionWithActiveVehicles(tx, idOrCode);
          if (!current) {
            throw new JunctionNotFoundError(idOrCode);
          }

          const { updates, result, skipUpdate } = await mutator(tx, current);

          if (skipUpdate || !updates || Object.keys(updates).length === 0) {
            return { junction: current, result, mutated: false };
          }

          // Enforce hard safety invariants before persisting any state change
          const nextDesiredNs = resolveField<SignalColor>(
            updates.desiredNsSignal as SignalColor | { set?: SignalColor },
            current.desiredNsSignal
          );
          const nextDesiredEw = resolveField<SignalColor>(
            updates.desiredEwSignal as SignalColor | { set?: SignalColor },
            current.desiredEwSignal
          );
          const nextActualNs = resolveField<SignalColor>(
            updates.actualNsSignal as SignalColor | { set?: SignalColor },
            current.actualNsSignal
          );
          const nextActualEw = resolveField<SignalColor>(
            updates.actualEwSignal as SignalColor | { set?: SignalColor },
            current.actualEwSignal
          );

          assertNoConflictingGreens({ ns: nextDesiredNs, ew: nextDesiredEw });
          assertNoConflictingGreens({ ns: nextActualNs, ew: nextActualEw });

          const nextPhase = resolveField<SignalPhase>(
            updates.currentPhase as SignalPhase | { set?: SignalPhase },
            current.currentPhase
          );
          if (nextPhase !== current.currentPhase) {
            assertValidTransition(current.currentPhase, nextPhase);
          }

          const { count } = await tx.junction.updateMany({
            where: {
              id: current.id,
              version: current.version,
            },
            data: {
              ...updates,
              version: { increment: 1 },
            },
          });

          if (count === 0) {
            throw new OptimisticLockError(current.id, current.version);
          }

          const updated = await findJunctionWithActiveVehicles(tx, current.id);
          if (!updated) {
            throw new JunctionNotFoundError(current.id);
          }

          return { junction: updated, result, mutated: true };
        },
        {
          maxWait: 15_000,
          timeout: 20_000,
        }
      );

      if (outcome.mutated) {
        publishJunctionUpdate(
          outcome.junction.id,
          outcome.junction,
          outcome.junction.code
        );
      }

      return { junction: outcome.junction, result: outcome.result };
    } catch (err) {
      if (isRetryablePrismaError(err) && attempt < maxRetries) {
        const backoffMs = 10 * attempt + Math.random() * 15;
        await sleep(backoffMs);
        continue;
      }
      throw err;
    }
  }

  throw new Error(
    `Failed to update junction ${idOrCode} after ${maxRetries} OCC retry attempts`
  );
  });
}
