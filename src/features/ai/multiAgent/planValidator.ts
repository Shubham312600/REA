import { getAgentDefinition } from './agentRegistry.ts';
import { validateLeadPlan } from './schemas.ts';
import type { AutonomyLevel, LeadPlan, LeadPlanTask, RunBudgetConfig } from './types.ts';

export interface ValidatedPlanResult {
  ok: true;
  plan: LeadPlan;
  executionOrder: string[];
  warnings: string[];
}

export interface InvalidPlanResult {
  ok: false;
  errors: string[];
}

/**
 * Detects dependency cycles using 3-color DFS and returns the first cycle path found.
 */
export function findDependencyCycle(tasks: readonly LeadPlanTask[]): string[] | null {
  const byId = new Map<string, LeadPlanTask>(tasks.map((t) => [t.taskId, t]));
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];

  const dfs = (id: string): string[] | null => {
    color.set(id, 1);
    stack.push(id);
    const task = byId.get(id);
    if (task) {
      for (const dep of task.dependsOn) {
        const depColor = color.get(dep) ?? 0;
        if (depColor === 1) {
          const idx = stack.indexOf(dep);
          return [...stack.slice(idx), dep];
        }
        if (depColor === 0 && byId.has(dep)) {
          const cycle = dfs(dep);
          if (cycle) return cycle;
        }
      }
    }
    stack.pop();
    color.set(id, 2);
    return null;
  };

  for (const task of tasks) {
    if ((color.get(task.taskId) ?? 0) === 0) {
      const cycle = dfs(task.taskId);
      if (cycle) return cycle;
    }
  }
  return null;
}

/**
 * Returns a deterministic topological ordering of plan task IDs (dependencies first).
 * Assumes the DAG has already been verified acyclic.
 */
export function topologicalSortTasks(tasks: readonly LeadPlanTask[]): string[] {
  const byId = new Map<string, LeadPlanTask>(tasks.map((t) => [t.taskId, t]));
  const visited = new Set<string>();
  const order: string[] = [];

  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const task = byId.get(id);
    if (task) {
      for (const dep of task.dependsOn) {
        if (byId.has(dep)) visit(dep);
      }
    }
    order.push(id);
  };

  for (const task of tasks) {
    visit(task.taskId);
  }
  return order;
}

export function validatePlanForExecution(
  rawPlan: unknown,
  opts: {
    expectedRunId: string;
    autonomyLevel: AutonomyLevel;
    budget: Pick<RunBudgetConfig, 'maxTasksPerRun'>;
  },
): ValidatedPlanResult | InvalidPlanResult {
  const schemaCheck = validateLeadPlan(rawPlan, {
    expectedRunId: opts.expectedRunId,
    maxTasks: opts.budget.maxTasksPerRun,
  });
  if (!schemaCheck.ok) {
    return { ok: false, errors: schemaCheck.errors };
  }

  const plan = schemaCheck.value;
  const errors: string[] = [];
  const warnings: string[] = [];

  const cycle = findDependencyCycle(plan.tasks);
  if (cycle) {
    errors.push(`Dependency cycle detected: ${cycle.join(' -> ')}.`);
  }

  for (const task of plan.tasks) {
    const agentDef = getAgentDefinition(task.agent);
    if (!task.readOnly && opts.autonomyLevel < 2) {
      errors.push(
        `Task "${task.taskId}" requests edits but autonomy level ${opts.autonomyLevel} is read-only.`,
      );
    }
    if (!task.readOnly && agentDef.readOnlyByDefault) {
      errors.push(
        `Task "${task.taskId}" requests mutating work on read-only agent "${task.agent}".`,
      );
    }
    if (!task.readOnly && opts.autonomyLevel === 3 && !task.requiresApproval) {
      warnings.push(
        `Task "${task.taskId}" performs mutations at autonomy level 3; explicit approval gates remain enforced by policy.`,
      );
    }
    if (task.requiredTools && task.requiredTools.length > 0) {
      const allowedSet = new Set(agentDef.allowedToolNames);
      for (const toolName of task.requiredTools) {
        if (!allowedSet.has(toolName)) {
          errors.push(
            `Task "${task.taskId}" requires tool "${toolName}" which is not permitted for agent "${task.agent}".`,
          );
        }
      }
    }
    if (!task.readOnly && (!task.acceptanceCriteria || task.acceptanceCriteria.length === 0)) {
      warnings.push(
        `Task "${task.taskId}" has no explicit acceptanceCriteria; completion requires verifiable evidence.`,
      );
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    plan,
    executionOrder: topologicalSortTasks(plan.tasks),
    warnings,
  };
}
