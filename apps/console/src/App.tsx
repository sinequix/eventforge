import { useMemo, useState } from "react";
import {
  Activity,
  Bot,
  Braces,
  ChevronRight,
  CircleAlert,
  FileCode2,
  Play,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import {
  api,
  explainDecisionError,
  type ActionItem,
  type DecisionFailure,
  type EventItem,
  type ForgeItem,
} from "./api";
import { AuditPanel } from "./components/AuditPanel";
import { Brand } from "./components/Brand";
import { ApprovalDialog, ForgeReviewDialog } from "./components/Dialogs";
import { demoNotice } from "./components/demo-notice";
import { EventInspector } from "./components/EventInspector";
import { relativeTime } from "./components/format";
import { MemoryPanel } from "./components/MemoryPanel";
import { RuntimePanel } from "./components/RuntimePanel";
import { ThemeControl } from "./components/ThemeControl";
import { Panel, ResourceBoundary } from "./components/ui";
import { WorkflowsPanel } from "./components/WorkflowsPanel";
import { type ConnectionStatus, useDashboard } from "./use-dashboard";
import { useOperations } from "./use-operations";

function providerColor(provider: string): string {
  return provider === "github"
    ? "provider-github"
    : provider === "linear"
      ? "provider-linear"
      : "provider-sentry";
}

/** The operations console, for a local or desktop control plane. */
export default function App() {
  const { resources, status, refreshing, refresh } = useDashboard();
  const state = useMemo(
    () => ({
      events: resources.events.data,
      actions: resources.actions.data,
      runs: resources.runs.data,
      audit: resources.audit.data,
      workflows: resources.workflows.data,
      connectors: resources.connectors.data,
      forges: resources.forges.data,
    }),
    [resources],
  );
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const { isBusy, run: runOperation } = useOperations();
  const [forgePrompt, setForgePrompt] = useState(
    "Connect Linear to GitHub and prepare a pull request when a high-priority issue is ready.",
  );
  // What was opened, as the reviewer first saw it. Dialogs render the current copy.
  const [openedAction, setOpenedAction] = useState<ActionItem>();
  const [decisionFailure, setDecisionFailure] = useState<DecisionFailure>();
  const [openedForge, setOpenedForge] = useState<ForgeItem>();
  const [forgeFailure, setForgeFailure] = useState<string>();
  const [selectedForgeFile, setSelectedForgeFile] = useState<string>();
  const [blockedDraft, setBlockedDraft] = useState<ForgeItem>();
  const [inspected, setInspected] = useState<EventItem>();

  // A refresh that was already running when the draft was blocked does not include it.
  const forges =
    blockedDraft && !state.forges.some((job) => job.id === blockedDraft.id)
      ? [blockedDraft, ...state.forges]
      : state.forges;
  const pending = useMemo(
    () => state.actions.filter((action) => action.status === "pending"),
    [state.actions],
  );
  const currentAction =
    openedAction && state.actions.find((action) => action.id === openedAction.id);
  const currentForge = openedForge && forges.find((job) => job.id === openedForge.id);
  const currentEvent =
    inspected && (state.events.find((event) => event.id === inspected.id) ?? inspected);
  const perform = (key: string, operation: () => Promise<void>) =>
    runOperation(key, async () => {
      setError(undefined);
      try {
        await operation();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Operation failed.");
      }
    });
  const runDemo = (provider: "github" | "linear" | "sentry") =>
    void perform(`demo:${provider}`, async () => {
      setNotice(`Receiving ${provider} event…`);
      const result = await api.demo(provider);
      await refresh();
      setNotice(demoNotice(provider, result));
    });
  const decideAction = (approved: boolean, reason?: string) => {
    if (!openedAction) return;
    void perform(`action:${openedAction.id}`, async () => {
      setDecisionFailure(undefined);
      try {
        // The version the reviewer saw, so a proposal that moved on is refused.
        const details = { version: openedAction.version, reason };
        await api.decideAction(openedAction.id, approved, details);
      } catch (caught) {
        setDecisionFailure(explainDecisionError(caught));
        await refresh();
        return;
      }
      setOpenedAction(undefined);
      await refresh();
      setNotice(
        approved
          ? "Action approved and recorded in the audit trail."
          : "Action rejected. No write was performed.",
      );
    });
  };
  const forge = () =>
    void perform("forge", async () => {
      const job = await api.forge(forgePrompt);
      setBlockedDraft(job.validation.passed ? undefined : job);
      await refresh();
      setNotice(
        job.status === "validated"
          ? "Connector draft validated. Review its requested scopes before approval."
          : "Forge draft was blocked by the security scanner.",
      );
    });
  const reviewForge = (forge: ForgeItem) => {
    setForgeFailure(undefined);
    setOpenedForge(forge);
    setSelectedForgeFile(forge.generatedFiles[0]?.path);
  };
  const decideForge = (id: string, approved: boolean) =>
    void perform(`forge:${id}`, async () => {
      setForgeFailure(undefined);
      try {
        await api.decideForge(id, approved);
      } catch (caught) {
        // Shown in the dialog: the page banner is behind its backdrop.
        setForgeFailure(caught instanceof Error ? caught.message : "Operation failed.");
        await refresh();
        return;
      }
      setOpenedForge(undefined);
      await refresh();
      setNotice(
        approved
          ? "Connector artifact approved. Installation remains a separate local action."
          : "Connector draft rejected.",
      );
    });
  return (
    <main className="console-shell min-h-screen">
      <div className="console-ambient fixed inset-0 -z-10" />
      <header className="mx-auto flex max-w-[1540px] items-center justify-between px-6 py-5 lg:px-10">
        <Brand />
        <div className="flex shrink-0 items-center gap-2 text-sm sm:gap-3">
          <ConnectionBadge status={status} />
          <ThemeControl />
          <button
            className="quiet-button refresh-button hidden sm:inline-flex"
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>
      <section className="mx-auto max-w-[1540px] px-6 pb-10 lg:px-10">
        <div className="hero-panel mb-6 flex flex-col gap-4 rounded-2xl p-5 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="eyebrow mb-1 text-xs font-medium uppercase tracking-[.18em]">
              Operations command center
            </p>
            <h2 className="max-w-2xl text-2xl font-semibold tracking-tight md:text-3xl">
              Every autonomous action remains visible, scoped, and reviewable.
            </h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="action-button"
              disabled={isBusy("demo:github")}
              onClick={() => runDemo("github")}
            >
              <Play size={15} /> {isBusy("demo:github") ? "Running…" : "Run GitHub CI demo"}
            </button>
            <button
              className="quiet-button"
              disabled={isBusy("demo:linear")}
              onClick={() => runDemo("linear")}
            >
              Linear event
            </button>
            <button
              className="quiet-button"
              disabled={isBusy("demo:sentry")}
              onClick={() => runDemo("sentry")}
            >
              Sentry alert
            </button>
          </div>
        </div>
        {notice && (
          <div
            role="status"
            className="notice mb-5 flex items-center gap-2 rounded-lg px-4 py-3 text-sm"
          >
            <ShieldCheck size={17} /> {notice}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="error-notice mb-5 flex items-center justify-between gap-3 rounded-lg px-4 py-3 text-sm"
          >
            <span>{error}</span>
            <button className="quiet-button text-xs" onClick={() => setError(undefined)}>
              Dismiss
            </button>
          </div>
        )}
        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Metric
            icon={<Activity />}
            label="Events received"
            value={state.events.length}
            detail="verified, demo & custom"
            color="cyan"
          />
          <Metric
            icon={<Bot />}
            label="Agent investigations"
            value={state.runs.length}
            detail={`${state.runs.filter((run) => run.status === "waiting_for_approval").length} waiting for review`}
            color="violet"
          />
          <Metric
            icon={<ShieldCheck />}
            label="Approval queue"
            value={pending.length}
            detail="writes require human decision"
            color="amber"
          />
          <Metric
            icon={<Workflow />}
            label="Enabled workflows"
            value={state.workflows.filter((workflow) => workflow.enabled).length}
            detail={`${state.workflows.length} defined`}
            color="emerald"
          />
        </section>
        <section className="mt-5 grid gap-5 xl:grid-cols-[1.4fr_.9fr]">
          <Panel
            title="Live event feed"
            icon={<Activity size={17} />}
            action={<span className="muted-text text-xs">Auto-refreshes every 5s</span>}
          >
            <ResourceBoundary
              resource={resources.events}
              empty="No events yet — run a demo to begin."
            >
              <div className="feed-list divide-y">
                {state.events.slice(0, 7).map((event) => (
                  <button
                    type="button"
                    key={event.id}
                    className="flex w-full items-center gap-3 py-3.5 text-left"
                    aria-haspopup="dialog"
                    onClick={() => setInspected(event)}
                  >
                    <span
                      className={`provider-badge rounded-md px-2 py-1 text-xs font-medium ${providerColor(event.provider)}`}
                    >
                      {event.provider}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {event.topic}{" "}
                        <span
                          className={
                            event.signatureStatus === "verified" || event.signatureStatus === "demo"
                              ? "muted-text font-normal"
                              : "validation-fail font-semibold"
                          }
                        >
                          · {event.signatureStatus}
                        </span>
                      </span>
                      <span className="muted-text mt-0.5 block text-xs">
                        {Object.keys(event.payload).length} normalized fields · secrets redacted
                      </span>
                    </span>
                    <span className="muted-text text-xs">{relativeTime(event.receivedAt)}</span>
                  </button>
                ))}
              </div>
            </ResourceBoundary>
          </Panel>
          <Panel title="Connector health" icon={<Braces size={17} />}>
            <ResourceBoundary resource={resources.connectors} empty="No connectors reported.">
              <div className="space-y-2.5">
                {state.connectors.map((connector) => (
                  <div
                    key={connector.provider}
                    className="soft-card flex items-center justify-between rounded-lg px-3.5 py-3"
                  >
                    <div>
                      <p className="text-sm capitalize">{connector.provider}</p>
                      <p className="muted-text mt-0.5 text-xs">
                        {connector.capabilities.join(" · ")}
                      </p>
                    </div>
                    <span
                      className={`status-pill ${connector.status === "configured" ? "status-ready" : "status-demo"}`}
                    >
                      {connector.status}
                    </span>
                  </div>
                ))}
              </div>
            </ResourceBoundary>
          </Panel>
        </section>
        <section className="mt-5 grid gap-5 xl:grid-cols-[1.2fr_1fr]">
          <Panel
            title="Approval queue"
            icon={<ShieldCheck size={17} />}
            action={<span className="warning-label text-xs">Default: approval required</span>}
          >
            <ResourceBoundary
              resource={{ ...resources.actions, data: pending }}
              empty="No pending writes. EventForge will never auto-approve a new workflow."
            >
              <div className="space-y-3">
                {pending.map((action) => (
                  <button
                    key={action.id}
                    className="approval-row group flex w-full items-center gap-3 rounded-xl p-4 text-left"
                    onClick={() => {
                      setDecisionFailure(undefined);
                      setOpenedAction(action);
                    }}
                  >
                    <CircleAlert size={19} className="shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{action.title}</p>
                      <p className="muted-text mt-1 text-xs">
                        {action.type.replaceAll("_", " ")} ·{" "}
                        {action.requiredCapabilities.join(", ")}
                      </p>
                    </div>
                    <ChevronRight size={18} className="approval-chevron shrink-0" />
                  </button>
                ))}
              </div>
            </ResourceBoundary>
          </Panel>
          <Panel title="Agent run log" icon={<Bot size={17} />}>
            <ResourceBoundary
              resource={resources.runs}
              empty="Investigations will appear here with resumable Codex thread IDs."
            >
              <div className="space-y-3">
                {state.runs.slice(0, 4).map((run) => (
                  <div key={run.id} className="soft-card rounded-lg p-3.5">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="status-pill status-demo">
                        {run.status.replaceAll("_", " ")}
                      </span>
                      <span className="muted-text text-xs">{relativeTime(run.startedAt)}</span>
                    </div>
                    <p className="secondary-text line-clamp-2 text-sm leading-5">
                      {run.summary ??
                        (run.status === "queued"
                          ? "Waiting for a free agent slot."
                          : "Starting investigation…")}
                    </p>
                    {run.threadId && (
                      <p className="thread-id mt-2 truncate font-mono text-[11px]">
                        Codex thread · {run.threadId}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </ResourceBoundary>
          </Panel>
        </section>
        <section className="mt-5 grid gap-5 xl:grid-cols-[1.15fr_.85fr]">
          <Panel
            title="Forge Studio"
            icon={<FileCode2 size={17} />}
            action={<span className="muted-text text-xs">Isolated draft · explicit install</span>}
          >
            <label className="sr-only" htmlFor="forge-prompt">
              Connector request
            </label>
            <textarea
              id="forge-prompt"
              value={forgePrompt}
              onChange={(event) => setForgePrompt(event.target.value)}
              className="forge-input min-h-24 w-full resize-y rounded-xl p-3.5 text-sm leading-6"
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="muted-text text-xs leading-5">
                Forge validates code and scopes first. Generated connectors never hot-load
                automatically.
              </p>
              <button
                className="action-button shrink-0"
                disabled={isBusy("forge") || forgePrompt.trim().length === 0}
                onClick={forge}
              >
                <Braces size={15} /> {isBusy("forge") ? "Forging…" : "Forge draft"}
              </button>
            </div>
            <div className="mt-4 space-y-2">
              {forges.slice(0, 2).map((forge) => (
                <div key={forge.id} className="soft-card rounded-lg p-3">
                  <div className="flex gap-2">
                    <FileCode2 size={16} className="forge-icon mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{forge.prompt}</p>
                      <p className="muted-text mt-1 text-xs">
                        Scopes: {forge.requestedScopes.join(", ")}
                      </p>
                    </div>
                    <span
                      className={`status-pill ${forge.status === "validated" ? "status-ready" : "status-demo"}`}
                    >
                      {forge.status}
                    </span>
                  </div>
                  {forge.validation.findings.length > 0 && (
                    <ul className="validation-fail mt-2 list-disc space-y-1 pl-4 text-xs">
                      {forge.validation.findings.map((finding) => (
                        <li key={finding}>{finding}</li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-3 flex items-center justify-between gap-3">
                    <span
                      className={`text-xs ${forge.validation.passed ? "validation-pass" : "validation-fail"}`}
                    >
                      {forge.validation.passed
                        ? "Scanner passed"
                        : `${forge.validation.findings.length} scanner finding${forge.validation.findings.length === 1 ? "" : "s"}`}
                    </span>
                    <button className="quiet-button text-xs" onClick={() => reviewForge(forge)}>
                      Review artifact
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Panel>
          <AuditPanel resource={resources.audit} />
        </section>
        <section className="mt-5 grid items-start gap-5 xl:grid-cols-2">
          <WorkflowsPanel resource={resources.workflows} />
          <MemoryPanel />
          <RuntimePanel health={resources.health} relay={resources.relay} />
        </section>
      </section>
      {openedAction && (
        <ApprovalDialog
          action={currentAction ?? openedAction}
          seenVersion={openedAction.version}
          missing={!currentAction}
          busy={isBusy(`action:${openedAction.id}`)}
          failure={decisionFailure}
          onClose={() => setOpenedAction(undefined)}
          onDecide={decideAction}
        />
      )}
      {currentEvent && (
        <EventInspector
          event={currentEvent}
          runs={state.runs}
          actions={state.actions}
          audit={state.audit}
          onClose={() => setInspected(undefined)}
        />
      )}
      {openedForge && (
        <ForgeReviewDialog
          forge={currentForge ?? openedForge}
          seenStatus={openedForge.status}
          missing={!currentForge}
          failure={forgeFailure}
          busy={isBusy(`forge:${openedForge.id}`)}
          selectedFilePath={selectedForgeFile}
          onSelectFile={setSelectedForgeFile}
          onClose={() => setOpenedForge(undefined)}
          onDecide={(approved) => decideForge(openedForge.id, approved)}
        />
      )}
    </main>
  );
}

function Metric({
  icon,
  label,
  value,
  detail,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  detail: string;
  color: "cyan" | "violet" | "amber" | "emerald";
}) {
  return (
    <div className="metric-card rounded-xl p-4">
      <div className={`metric-icon metric-${color} mb-7 inline-flex rounded-lg p-2`}>{icon}</div>
      <p className="text-2xl font-semibold tracking-tight">{value}</p>
      <p className="secondary-text mt-1 text-sm">{label}</p>
      <p className="dim-text mt-1 text-xs">{detail}</p>
    </div>
  );
}
function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  return (
    <span
      className={`connection-status connection-${status} hidden sm:inline-flex sm:items-center sm:gap-2`}
    >
      <span className="connection-indicator h-1.5 w-1.5 rounded-full" /> Control plane {status}
    </span>
  );
}
