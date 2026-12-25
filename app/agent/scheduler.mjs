import { validateBudget } from "./contracts.mjs";

export function createScheduler({ budget, clock = () => performance.now() } = {}) {
  const budgetCheck = validateBudget(budget);
  if (!budgetCheck.ok) {
    throw new TypeError(`Invalid budget: ${budgetCheck.error}`);
  }
  if (typeof clock !== "function") {
    throw new TypeError("clock must be a function");
  }

  const normalizedBudget = budgetCheck.budget;

  async function runCycle({ perceive, reason, execute, verify, signal, onCheckpoint } = {}) {
    for (const [name, fn] of [
      ["perceive", perceive],
      ["reason", reason],
      ["execute", execute],
      ["verify", verify],
    ]) {
      if (typeof fn !== "function") {
        throw new TypeError(`${name} must be a function`);
      }
    }
    if (onCheckpoint !== undefined && typeof onCheckpoint !== "function") {
      throw new TypeError("onCheckpoint must be a function");
    }

    const startedAt = clock();
    let step = 0;
    let actionsExecuted = 0;
    let lastOutcome = null;
    let checkpointedCurrentState = false;

    const elapsedMs = () => Math.max(0, clock() - startedAt);

    const checkpoint = async () => {
      if (onCheckpoint) {
        await onCheckpoint({
          step,
          actionsExecuted,
          elapsedMs: elapsedMs(),
          lastOutcome,
        });
      }
      checkpointedCurrentState = true;
    };

    const checkAbortOrTime = () => {
      if (signal?.aborted) {
        return "cancelled";
      }
      if (elapsedMs() >= normalizedBudget.maxWallMs) {
        return "time-budget-exceeded";
      }
      return null;
    };

    const stop = async (stopReason, ok = false) => {
      if (!checkpointedCurrentState) {
        await checkpoint();
      }
      return {
        ok,
        stopReason,
        step,
        actionsExecuted,
        elapsedMs: elapsedMs(),
        lastOutcome,
      };
    };

    while (true) {
      const preStop = checkAbortOrTime();
      if (preStop) {
        return stop(preStop);
      }
      if (actionsExecuted >= normalizedBudget.maxActions) {
        return stop("action-budget-exceeded");
      }

      checkpointedCurrentState = false;
      const observation = await perceive({ step, signal, budget: normalizedBudget });

      const afterPerceiveStop = checkAbortOrTime();
      if (afterPerceiveStop) {
        return stop(afterPerceiveStop);
      }

      const decision = await reason({ step, observation, signal, budget: normalizedBudget });

      const afterReasonStop = checkAbortOrTime();
      if (afterReasonStop) {
        return stop(afterReasonStop);
      }

      if (decision?.done === true || decision?.action?.type === "done") {
        step += 1;
        lastOutcome = decision;
        await checkpoint();
        return stop("done", true);
      }

      const execution = await execute({
        step,
        observation,
        decision,
        signal,
        budget: normalizedBudget,
      });
      actionsExecuted += 1;

      const afterExecuteStop = checkAbortOrTime();
      if (afterExecuteStop) {
        lastOutcome = execution;
        return stop(afterExecuteStop);
      }

      const verification = await verify({
        step,
        observation,
        decision,
        execution,
        signal,
        budget: normalizedBudget,
      });

      step += 1;
      lastOutcome = verification;
      await checkpoint();

      if (verification?.done === true) {
        return stop("done", true);
      }
      if (verification?.stalled === true) {
        return stop("stalled", false);
      }
    }
  }

  return { runCycle };
}
