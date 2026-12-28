import { Plug } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { ConnectionItem, ConnectionProvider, CreatedConnection } from "../api";
import { useApi } from "../api-context";
import type { Resource } from "../use-dashboard";
import { CopyText } from "./CopyText";
import { formatDate } from "./format";
import { Panel, ResourceBoundary } from "./ui";

const NAMES: Record<ConnectionProvider, string> = {
  github: "GitHub",
  linear: "Linear",
  sentry: "Sentry",
};
const name = (provider: string) => NAMES[provider as ConnectionProvider] ?? provider;

/** Linear and Sentry make their own secret, once the webhook exists there. */
const SETUP: Record<ConnectionProvider, string[]> = {
  github: [
    "In the GitHub repository, open Settings, then Webhooks, then Add webhook.",
    "Paste the URL as Payload URL and the secret as Secret.",
    "Set Content type to application/json.",
    "Choose “Let me select individual events”: Issues, Issue comments, Pull requests, Workflow runs, Check runs.",
    "Save. The first delivery appears in the event feed.",
  ],
  linear: [
    "In Linear, open Settings, then API, and create a webhook with the URL above.",
    "Copy the webhook’s signing secret, paste it below and save.",
  ],
  sentry: [
    "In Sentry, create an internal integration and set its webhook URL to the one above.",
    "Copy the integration’s Client Secret, paste it below and save.",
  ],
};

function SecretForm({
  provider,
  busy,
  onSave,
}: {
  provider: string;
  busy: boolean;
  onSave: (secret: string) => void;
}) {
  const [secret, setSecret] = useState("");
  const ready = secret.trim().length >= 16 && secret.trim().length <= 256;
  return (
    <form
      className="mt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSave(secret.trim());
      }}
    >
      <label className="dim-text block text-xs">
        {name(provider)} signing secret (16 to 256 characters)
        <input
          type="password"
          autoComplete="off"
          required
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          className="forge-input mt-1 w-full rounded-lg p-2.5 text-sm"
        />
      </label>
      <button type="submit" className="action-button mt-2" disabled={busy || !ready}>
        {busy ? "Working…" : "Save secret"}
      </button>
    </form>
  );
}

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="secondary-text mt-3 list-decimal space-y-1 pl-5 text-sm leading-6">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ol>
  );
}

export function ConnectionsPanel({
  resource,
  canManage,
  onChanged,
}: {
  resource: Resource<ConnectionItem[]>;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const api = useApi();
  const [provider, setProvider] = useState<ConnectionProvider>("github");
  // Held only here, and only until dismissed: the service shows a secret once.
  const [created, setCreated] = useState<CreatedConnection>();
  const [confirming, setConfirming] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const perform = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await operation();
      await onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Operation failed.");
    }
    setBusy(false);
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    void perform(async () => {
      setCreated(await api.createConnection(provider));
    });
  };

  const saveSecret = (id: string, secret: string) =>
    void perform(async () => {
      const saved = await api.setConnectionSecret(id, secret);
      setCreated((current) => (current?.id === id ? saved : current));
    });

  const remove = (id: string) =>
    void perform(async () => {
      await api.deleteConnection(id);
      setConfirming(undefined);
      setCreated((current) => (current?.id === id ? undefined : current));
    });

  return (
    <div id="connections">
      <Panel title="Webhook connections" icon={<Plug size={17} />}>
        {error && (
          <p role="alert" className="error-notice mb-3 rounded-lg px-4 py-3 text-sm">
            {error}
          </p>
        )}
        {created && (
          <div className="dialog-detail mb-4 rounded-lg p-4">
            <p role="status" className="text-sm font-medium">
              {created.secret
                ? `${name(created.provider)} connection created. Copy these now: the secret is not shown again.`
                : created.enabled
                  ? `${name(created.provider)} signing secret saved. Deliveries are now accepted.`
                  : `${name(created.provider)} connection created. It needs its signing secret.`}
            </p>
            <CopyText label="Webhook URL" value={created.url} />
            {created.secret && <CopyText label="Signing secret" value={created.secret} />}
            {(created.secret || !created.enabled) && (
              <Steps items={SETUP[created.provider as ConnectionProvider] ?? []} />
            )}
            {!created.secret && !created.enabled && (
              <SecretForm
                provider={created.provider}
                busy={busy}
                onSave={(secret) => saveSecret(created.id, secret)}
              />
            )}
            <button
              type="button"
              className="quiet-button mt-3 text-xs"
              onClick={() => setCreated(undefined)}
            >
              {created.secret ? "I copied them, hide the secret" : "Close"}
            </button>
          </div>
        )}
        <ResourceBoundary resource={resource} empty="No webhook connections yet.">
          <ul className="space-y-2.5">
            {resource.data.map((connection) => (
              <li key={connection.id} className="soft-card rounded-lg px-3.5 py-3">
                <p className="text-sm font-medium">
                  {name(connection.provider)}{" "}
                  <span
                    className={`status-pill ${connection.enabled ? "status-ready" : "status-demo"}`}
                  >
                    {connection.enabled ? "enabled" : "disabled"}
                  </span>
                </p>
                {!connection.enabled && (
                  <p className="warning-label mt-1 text-xs">Waiting for its signing secret</p>
                )}
                <p className="secondary-text mt-1 break-all font-mono text-xs">{connection.url}</p>
                <p className="muted-text mt-1 text-xs">
                  Added {formatDate(connection.createdAt)} ·{" "}
                  {connection.lastReceivedAt
                    ? `last delivery ${formatDate(connection.lastReceivedAt)}`
                    : "nothing received yet"}
                </p>
                {/* The card above has this field while it shows the same connection. */}
                {canManage && !connection.enabled && created?.id !== connection.id && (
                  <SecretForm
                    provider={connection.provider}
                    busy={busy}
                    onSave={(secret) => saveSecret(connection.id, secret)}
                  />
                )}
                {canManage &&
                  (confirming === connection.id ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                      <p className="secondary-text">
                        Delete this connection? {name(connection.provider)} deliveries to it will be
                        refused.
                      </p>
                      <button
                        type="button"
                        className="action-button"
                        disabled={busy}
                        onClick={() => remove(connection.id)}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={busy}
                        onClick={() => setConfirming(undefined)}
                      >
                        Keep it
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="quiet-button mt-2 text-xs"
                      disabled={busy}
                      onClick={() => setConfirming(connection.id)}
                    >
                      Delete
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </ResourceBoundary>
        {canManage ? (
          <form className="mt-4" onSubmit={create}>
            <label className="dim-text block text-xs">
              Source
              <select
                value={provider}
                onChange={(event) => setProvider(event.target.value as ConnectionProvider)}
                className="forge-input mt-1 w-full rounded-lg p-2.5 text-sm"
              >
                <option value="github">GitHub</option>
                <option value="linear">Linear</option>
                <option value="sentry">Sentry</option>
              </select>
            </label>
            <p className="muted-text mt-2 text-xs leading-5">
              {provider === "github"
                ? "A secret is generated for you. The URL and the setup steps appear after you add it."
                : `${name(provider)} makes its own secret. Add the connection to get the URL, then paste that secret here.`}
            </p>
            <button type="submit" className="action-button mt-3" disabled={busy}>
              {busy ? "Working…" : `Add ${name(provider)} connection`}
            </button>
          </form>
        ) : (
          <p className="muted-text mt-3 text-xs">
            Owners and admins of this workspace manage connections.
          </p>
        )}
      </Panel>
    </div>
  );
}
