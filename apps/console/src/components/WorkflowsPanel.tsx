import { Workflow } from "lucide-react";
import type { WorkflowItem } from "../api";
import type { Resource } from "../use-dashboard";
import { Panel, ResourceBoundary } from "./ui";

const words = (value: string) => value.replaceAll("_", " ");

export function WorkflowsPanel({ resource }: { resource: Resource<WorkflowItem[]> }) {
  return (
    <Panel
      title="Workflows & policy"
      icon={<Workflow size={17} />}
      action={<span className="muted-text text-xs">Read only</span>}
    >
      <ResourceBoundary resource={resource} empty="No workflows are defined.">
        <div className="space-y-2.5">
          {resource.data.map((workflow) => (
            <details key={workflow.id} className="soft-card rounded-lg px-3.5 py-3">
              <summary className="cursor-pointer text-sm">
                <span className="font-medium">{workflow.name}</span>{" "}
                <span
                  className={`status-pill ${workflow.enabled ? "status-ready" : "status-demo"}`}
                >
                  {workflow.enabled ? "enabled" : "disabled"}
                </span>
                <span className="muted-text mt-1 block text-xs">
                  {workflow.trigger.provider}:{workflow.trigger.topic} ·{" "}
                  {words(workflow.policy.approvalMode)}
                </span>
              </summary>
              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                {facts(workflow).map(([label, value]) => (
                  <div key={label}>
                    <dt className="dim-text text-xs uppercase tracking-wider">{label}</dt>
                    <dd className="secondary-text mt-0.5 break-all">{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ))}
        </div>
      </ResourceBoundary>
    </Panel>
  );
}

/** An empty allowlist permits nothing, so it reads "None". */
function facts({ policy, ...workflow }: WorkflowItem): Array<[string, string]> {
  const list = (values: string[]) => values.map(words).join(", ") || "None";
  return [
    ["Policy version", policy.version === undefined ? "Not specified" : String(policy.version)],
    ["Agent profile", workflow.agentProfile],
    ["Memory scope", workflow.memoryScope],
    [
      "Trigger filters",
      Object.keys(workflow.filters).length === 0 ? "None" : JSON.stringify(workflow.filters),
    ],
    ["Capabilities", list(policy.allowedCapabilities)],
    ["Providers", list(policy.allowedProviders)],
    ["Repositories", policy.allowedRepositories.join(", ") || "None"],
    ["Paths", policy.allowedPaths.join(", ") || "None"],
    ["Domains", policy.allowedDomains.join(", ") || "None"],
  ];
}
