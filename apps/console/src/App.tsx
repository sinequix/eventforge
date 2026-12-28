import { useMemo, useState } from "react";
import { Activity, Bot, Braces, FileCode2, Play, ShieldCheck, Workflow } from "lucide-react";
import {
  explainDecisionError,
  type ActionItem,
  type DecisionFailure,
  type EventItem,
  type ForgeItem,
  type RunItem,
} from "./api";
import { useApi } from "./api-context";
import { ApprovalQueue } from "./components/ApprovalQueue";
import { ConnectionsPanel } from "./components/ConnectionsPanel";
import { AuditPanel } from "./components/AuditPanel";
import { Brand } from "./components/Brand";
import { DecisionHistory } from "./components/DecisionHistory";
import { ApprovalDialog, ForgeReviewDialog } from "./components/Dialogs";
import { demoNotice } from "./components/demo-notice";
import { EventFeed } from "./components/EventFeed";
import { EventInspector } from "./components/EventInspector";
import { MemoryPanel } from "./components/MemoryPanel";
import { RunDialog } from "./components/RunDialog";
import { RunLog } from "./components/RunLog";
import { RuntimePanel } from "./components/RuntimePanel";
import { ThemeControl } from "./components/ThemeControl";
import { needsApiToken, TokenRequired } from "./components/TokenRequired";
import { Panel, ResourceBoundary, ViewAll } from "./components/ui";
import { WorkflowsPanel } from "./components/WorkflowsPanel";
import { type ConnectionStatus, useDashboard } from "./use-dashboard";
import { useOpenProposal } from "./use-open-proposal";
import { useOperations } from "./use-operations";
import { useTitleCount } from "./use-title-count";

const FORGE_PREVIEW = 2;
// `POST /forge` refuses anything shorter.
const MIN_PROMPT = 8;

/** What the hosted service adds around the console. */
export type HostedChrome = {
  /** The signed-in user's role in the workspace. */
  role?: string;
  headerActions: React.ReactNode;
  banner?: React.ReactNode;
};

/** The operations console. Which control plane it talks to comes from ApiContext. */
export default function App({ chrome }: { chrome?: HostedChrome }) {
  const api = useApi();
  const hosted = api.hosted === true;
  const canManageConnections = chrome?.role === "owner" || chrome?.role === "admin";
  // What the hosted API accepts from this role. A local console has no roles.
  const canOperate = !hosted || canManageConnections || chrome?.role === "operator";
  const isOwner = !hosted || chrome?.role === "owner";
  const { resources, status, refreshing, refresh, refreshOnRequest } = useDashboard();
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
  const [allForges, setAllForges] = useState(false);
  const [openedRun, setOpenedRun] = useState<RunItem>();
  const [retryFailure, setRetryFailure] = useState<string>();
  const [retryNote, setRetryNote] = useState<string>();
  const [cancelFailure, setCancelFailure] = useState<string>();

  // A hosted 401 goes back to the sign-in page instead.
  const locked = !hosted && needsApiToken(Object.values(resources));
  // Nothing has arrived and nothing can: a new workspace.
  const firstRun =
    hosted &&
    resources.events.updatedAt !== undefined &&
    resources.connections.updatedAt !== undefined &&
    state.events.length === 0 &&
    resources.connections.data.length === 0;
  const promptTooShort = forgePrompt.trim().length < MIN_PROMPT;

  // A refresh that was already running when the draft was blocked does not include it.
  const forges =
    blockedDraft && !state.forges.some((job) => job.id === blockedDraft.id)
      ? [blockedDraft, ...state.forges]
      : state.forges;
  const pending = useMemo(
    () => state.actions.filter((action) => action.status === "pending"),
    [state.actions],
  );
  useTitleCount(pending.length);
  const currentAction =
    openedAction && state.actions.find((action) => action.id === openedAction.id);
  const currentForge = openedForge && forges.find((job) => job.id === openedForge.id);
  const currentEvent =
    inspected && (state.events.find((event) => event.id === inspected.id) ?? inspected);
  const listedRun = openedRun && state.runs.find((run) => run.id === openedRun.id);
  // A cancellation the list does not show yet, because the refresh after it failed, still counts.
  const currentRun =
    openedRun?.cancelledAt && !listedRun?.cancelledAt ? openedRun : (listedRun ?? openedRun);
  const openRun = (run: RunItem) => {
    setRetryFailure(undefined);
    setRetryNote(undefined);
    setCancelFailure(undefined);
    setOpenedRun(run);
  };
  const cancelTarget =
    currentRun?.status === "queued" || currentRun?.status === "running" ? currentRun.id : undefined;
  const cancelRun = (reason?: string) => {
    if (!cancelTarget) return;
    void perform(`cancel:${cancelTarget}`, async () => {
      setCancelFailure(undefined);
      let run: RunItem;
      try {
        run = await api.cancelRun(cancelTarget, reason);
      } catch (caught) {
        setCancelFailure(caught instanceof Error ? caught.message : "Operation failed.");
        // A refusal means the run moved on, so show where it is now.
        await refresh();
        return;
      }
      setRetryNote("The run was cancelled.");
      // The dialog may have been closed meanwhile, with another one open now.
      setOpenedRun((open) => (open?.id === run.id ? run : open));
      await refresh();
    });
  };
  const retryTarget =
    currentRun?.status === "failed" && currentRun.workflowId && currentRun.eventId
      ? { workflowId: currentRun.workflowId, eventId: currentRun.eventId }
      : undefined;
  const retryKey = retryTarget && `retry:${retryTarget.workflowId}:${retryTarget.eventId}`;
  const retry = () => {
    if (!retryTarget || !retryKey) return;
    void perform(retryKey, async () => {
      setRetryFailure(undefined);
      let run: RunItem;
      try {
        run = await api.retryRun(retryTarget.workflowId, retryTarget.eventId);
      } catch (caught) {
        // Shown in the dialog: the page banner is behind its backdrop.
        setRetryFailure(caught instanceof Error ? caught.message : "Operation failed.");
        return;
      }
      await refresh();
      setRetryNote(
        run.status === "queued"
          ? "The retry is queued and has not started. It runs when an agent slot is free."
          : "The retry was accepted.",
      );
      setOpenedRun(run);
    });
  };
  const openAction = (action: ActionItem) => {
    setDecisionFailure(undefined);
    setOpenedAction(action);
  };
  // Opens the proposal to be read. Nothing is decided, and the dialog starts on its close button.
  useOpenProposal(refresh, (proposalId) => {
    if (openedAction?.id === proposalId) return;
    const action = state.actions.find((item) => item.id === proposalId);
    if (resources.actions.error)
      setNotice(`The notified proposal could not be checked. ${resources.actions.error}`);
    else if (!action) setNotice("The notified proposal is no longer there.");
    else if (action.status !== "pending")
      setNotice(`The notified proposal is already ${action.status}: ${action.title}`);
    else if (openedAction || currentRun || currentEvent || openedForge)
      setNotice(`Another proposal is waiting in the approval queue: ${action.title}`);
    else openAction(action);
  });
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
      setNotice(`${hosted ? "Demo data. " : ""}${demoNotice(provider, result)}`);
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
          ? hosted
            ? "Connector artifact approved. Approval installs and runs nothing."
            : "Connector artifact approved. Installation remains a separate local action."
          : "Connector draft rejected.",
      );
    });
  return (
    <main className="console-shell min-h-screen">
      <div className="console-ambient fixed inset-0 -z-10" />
      <header
        className={`mx-auto flex max-w-[1540px] items-center justify-between px-6 py-5 lg:px-10 ${chrome ? "flex-wrap gap-3" : ""}`}
      >
        <Brand />
        <div
          className={`flex items-center gap-2 text-sm sm:gap-3 ${chrome ? "flex-wrap" : "shrink-0"}`}
        >
          {!locked && <ConnectionBadge status={status} label={hosted ? "Service" : undefined} />}
          <ThemeControl />
          <button
            className="quiet-button refresh-button hidden sm:inline-flex"
            disabled={refreshing}
            onClick={() => void refreshOnRequest()}
          >
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
          {chrome?.headerActions}
        </div>
      </header>
      {locked && (
        <section className="mx-auto max-w-3xl px-6 pb-10">
          <TokenRequired desktop={Boolean(window.eventforgeDesktop)} />
        </section>
      )}
      {/* Hidden rather than removed, so a typed prompt or search survives. */}
      <section className="mx-auto max-w-[1540px] px-6 pb-10 lg:px-10" hidden={locked}>
        <div className="hero-panel mb-6 flex flex-col gap-4 rounded-2xl p-5 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="eyebrow mb-1 text-xs font-medium uppercase tracking-[.18em]">
              Operations command center
            </p>
            <h2 className="max-w-2xl text-2xl font-semibold tracking-tight md:text-3xl">
              Every autonomous action remains visible, scoped, and reviewable.
            </h2>
          </div>
          {canOperate && (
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
                {hosted ? "Linear demo" : "Linear event"}
              </button>
              <button
                className="quiet-button"
                disabled={isBusy("demo:sentry")}
                onClick={() => runDemo("sentry")}
              >
                {hosted ? "Sentry demo" : "Sentry alert"}
              </button>
            </div>
          )}
        </div>
        {chrome?.banner}
        {firstRun && (
          <div className="hero-panel mb-6 rounded-2xl p-5">
            <h2 className="text-lg font-semibold">Get your first event</h2>
            <p className="secondary-text mt-2 text-sm leading-6">
              Connect a source, or run a demo to see how an investigation and an approval look. Demo
              events are made-up sample data and are marked “demo”.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {canManageConnections && (
                <a className="action-button" href="#connections">
                  Connect a source
                </a>
              )}
              {canOperate && (
                <button
                  type="button"
                  className="quiet-button"
                  disabled={isBusy("demo:github")}
                  onClick={() => runDemo("github")}
                >
                  Try a demo event
                </button>
              )}
            </div>
            {!canManageConnections && (
              <p className="muted-text mt-2 text-xs">
                An owner or admin of this workspace can connect a source.
              </p>
            )}
          </div>
        )}
        {hosted && (
          <div className="mb-5">
            <ConnectionsPanel
              resource={resources.connections}
              canManage={canManageConnections}
              onChanged={refresh}
            />
          </div>
        )}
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
          <EventFeed resource={resources.events} onOpen={setInspected} />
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
          <ApprovalQueue resource={resources.actions} onOpen={openAction} />
          <RunLog resource={resources.runs} onOpen={openRun} />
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
              aria-describedby={promptTooShort ? "forge-prompt-hint" : undefined}
              aria-invalid={promptTooShort}
            />
            {promptTooShort && (
              <p id="forge-prompt-hint" className="validation-fail mt-2 text-xs">
                Describe the connector in at least {MIN_PROMPT} characters.
              </p>
            )}
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="muted-text text-xs leading-5">
                Forge validates code and scopes first. Generated connectors never hot-load
                automatically.
              </p>
              {canOperate && (
                <button
                  className="action-button shrink-0"
                  disabled={isBusy("forge") || promptTooShort}
                  onClick={forge}
                >
                  <Braces size={15} /> {isBusy("forge") ? "Forging…" : "Forge draft"}
                </button>
              )}
            </div>
            <div className={`mt-4 space-y-2 ${allForges ? "max-h-[32rem] overflow-y-auto" : ""}`}>
              {(allForges ? forges : forges.slice(0, FORGE_PREVIEW)).map((forge) => (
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
            <ViewAll
              total={forges.length}
              preview={FORGE_PREVIEW}
              all={allForges}
              onToggle={() => setAllForges(!allForges)}
            />
          </Panel>
          <AuditPanel resource={resources.audit} />
        </section>
        <section className="mt-5 grid items-start gap-5 xl:grid-cols-2">
          <DecisionHistory resource={resources.actions} onOpen={openAction} />
          <WorkflowsPanel
            resource={resources.workflows}
            canChange={isOwner}
            onSetEnabled={async (workflow, enabled) => {
              await api.setWorkflowEnabled(workflow.id, enabled);
              await refresh();
            }}
          />
          <MemoryPanel />
          <RuntimePanel health={resources.health} relay={resources.relay} usage={resources.usage} />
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
          readOnly={!canOperate}
        />
      )}
      {currentRun && (
        <RunDialog
          // Remounts when a retry replaces the run, so focus starts over.
          key={currentRun.id}
          run={currentRun}
          onRetry={canOperate && retryTarget ? retry : undefined}
          retrying={retryKey !== undefined && isBusy(retryKey)}
          underway={state.runs.some(
            (run) =>
              run.workflowId === currentRun.workflowId &&
              run.eventId === currentRun.eventId &&
              (run.status === "queued" || run.status === "running"),
          )}
          retryFailure={retryFailure}
          note={retryNote}
          onCancel={canOperate && cancelTarget ? cancelRun : undefined}
          cancelling={cancelTarget !== undefined && isBusy(`cancel:${cancelTarget}`)}
          cancelFailure={cancelFailure}
          event={state.events.find((event) => event.id === currentRun.eventId)}
          action={state.actions.find((action) => action.id === currentRun.actionProposalId)}
          // One dialog at a time: the run closes as the linked record opens.
          onOpenEvent={(event) => {
            setOpenedRun(undefined);
            setInspected(event);
          }}
          onOpenAction={(action) => {
            setOpenedRun(undefined);
            openAction(action);
          }}
          onClose={() => setOpenedRun(undefined)}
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
          readOnly={!isOwner}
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
function ConnectionBadge({
  status,
  label = "Control plane",
}: {
  status: ConnectionStatus;
  label?: string;
}) {
  return (
    <span
      className={`connection-status connection-${status} hidden sm:inline-flex sm:items-center sm:gap-2`}
    >
      <span className="connection-indicator h-1.5 w-1.5 rounded-full" /> {label} {status}
    </span>
  );
}
