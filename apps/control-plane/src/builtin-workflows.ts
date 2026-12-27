import { isDeepStrictEqual } from "node:util";
import type { EventForgeStore, WorkflowDefinition } from "@eventforge/core";

type Logger = { warn: (object: Record<string, unknown>, message: string) => void };

/**
 * Brings the built-in workflows up to date without undoing what an operator changed.
 *
 * Code and configuration define what a built-in is: name, trigger, filters and profile.
 * The stored policy and enabled flag are kept. Configuration may narrow a stored policy
 * (an explicit EVENTFORGE_ALLOWED_REPOS) and never widens it; a narrowed policy gets a
 * new version, so proposals made under the older one can no longer be approved.
 *
 * An unchanged record is not written: the policy digest covers the version, so a needless
 * write with a new version would invalidate every pending proposal at each start.
 */
export function reconcileBuiltinWorkflows(
  store: EventForgeStore,
  definitions: WorkflowDefinition[],
  /** The configured repositories, only when the operator listed them explicitly. */
  restrictedRepositories: string[] | undefined,
  log: Logger,
): void {
  // A fresh store is not audited: nothing in it changed.
  const upgrading = definitions.some((definition) => store.workflowById(definition.id));
  for (const definition of definitions) {
    const stored = store.workflowById(definition.id);
    if (!stored) {
      store.addWorkflow(definition);
      if (upgrading)
        store.audit(
          definition.workspaceId,
          "workflow",
          definition.id,
          `Startup added the built-in workflow ${definition.name} (${definition.enabled ? "enabled" : "disabled"}).`,
        );
      continue;
    }
    const kept = stored.policy.allowedRepositories;
    const narrowed = restrictedRepositories
      ? kept.filter((repository) => restrictedRepositories.includes(repository))
      : kept;
    const policy =
      narrowed.length === kept.length
        ? stored.policy
        : { ...stored.policy, allowedRepositories: narrowed, version: stored.policy.version + 1 };
    const ignored = definition.policy.allowedRepositories.filter(
      (repository) => !narrowed.includes(repository),
    );
    if (ignored.length)
      log.warn(
        { workflowId: definition.id, repositories: ignored },
        "configured repositories are not in the stored workflow policy and were not added",
      );
    const merged = { ...definition, enabled: stored.enabled, policy };
    if (isDeepStrictEqual(merged, stored)) continue;
    store.addWorkflow(merged);
    const removed = kept.filter((repository) => !narrowed.includes(repository));
    store.audit(
      definition.workspaceId,
      "workflow",
      definition.id,
      removed.length
        ? `Startup removed ${removed.join(", ")} from the policy to match EVENTFORGE_ALLOWED_REPOS; policy version ${policy.version}.`
        : "Startup updated the built-in workflow definition; policy and enabled state were kept.",
    );
  }
}
