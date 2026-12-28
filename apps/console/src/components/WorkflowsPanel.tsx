import { useState } from "react";
import { Workflow } from "lucide-react";
import type { WorkflowItem } from "../api";
import { useApi } from "../api-context";
import type { Resource } from "../use-dashboard";
import { Panel, ResourceBoundary } from "./ui";

const words = (value: string) => value.replaceAll("_", " ");

type SetEnabled = (workflow: WorkflowItem, enabled: boolean) => Promise<void>;

export function WorkflowsPanel({
  resource,
  onSetEnabled,
  canChange = true,
}: {
  resource: Resource<WorkflowItem[]>;
  onSetEnabled: SetEnabled;
  /** False for a hosted role that may only read workflows. */
  canChange?: boolean;
}) {
  return (
    <Panel
      title="Workflows & policy"
      icon={<Workflow size={17} />}
      action={<span className="muted-text text-xs">Policy is read only</span>}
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
              {canChange ? (
                <EnabledSwitch workflow={workflow} onSetEnabled={onSetEnabled} />
              ) : (
                <p className="muted-text mt-3 text-xs">Workspace owners change workflows.</p>
              )}
            </details>
          ))}
        </div>
      </ResourceBoundary>
    </Panel>
  );
}

/** Enabling is confirmed first, because from then on events start runs unasked. */
function EnabledSwitch({
  workflow,
  onSetEnabled,
}: {
  workflow: WorkflowItem;
  onSetEnabled: SetEnabled;
}) {
  const { hosted } = useApi();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  const change = async (enabled: boolean) => {
    setBusy(true);
    setFailure(undefined);
    try {
      await onSetEnabled(workflow, enabled);
      setConfirming(false);
    } catch (caught) {
      // Shown here: the page banner is far above this panel.
      setFailure(caught instanceof Error ? caught.message : "Operation failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 text-sm">
      {failure && (
        <p role="alert" className="error-notice mb-3 rounded-lg px-4 py-3">
          {failure}
        </p>
      )}
      {workflow.enabled ? (
        <>
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => void change(false)}
          >
            {busy ? "Working…" : "Disable workflow"}
          </button>
          <p className="muted-text mt-2 text-xs">
            Disabling stops new events from starting it. A run still waiting for a slot will not
            start; one already running continues.
          </p>
        </>
      ) : confirming ? (
        <>
          <p className="secondary-text">{enablingEffect(workflow, hosted)}</p>
          <div className="mt-3 flex flex-wrap gap-3">
            <button
              type="button"
              className="action-button"
              disabled={busy}
              onClick={() => void change(true)}
            >
              {busy ? "Working…" : "Confirm enable"}
            </button>
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="quiet-button" onClick={() => setConfirming(true)}>
          Enable workflow
        </button>
      )}
    </div>
  );
}

function enablingEffect({ trigger, policy }: WorkflowItem, hosted?: boolean): string {
  const readOnly = policy.allowedCapabilities.every((capability) => capability === "read");
  const quota = hosted ? "daily investigation limit" : "hourly agent-run quota";
  return [
    `New ${trigger.provider} events that match it will start an investigation on their own.`,
    // GitHub issue events are assessed without a model, so they use no quota.
    trigger.provider === "github"
      ? `Each one that calls a model uses a run from the ${quota}.`
      : `Each one uses a run from the ${quota}.`,
    readOnly ? "It can only read." : "Any write it proposes still follows its approval policy.",
  ].join(" ");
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
