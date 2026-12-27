import { Lock } from "lucide-react";
import type { Resource } from "../use-dashboard";
import { Panel } from "./ui";

/** True when a local control plane refused a request for lack of its API token. */
export function needsApiToken(
  resources: Array<Pick<Resource<unknown>, "error" | "errorStatus">>,
): boolean {
  // A remote control plane also answers 401, for a missing session.
  return resources.some(
    (resource) => resource.errorStatus === 401 && /API token/i.test(resource.error ?? ""),
  );
}

export function TokenRequired({ desktop }: { desktop: boolean }) {
  return (
    <Panel title="This control plane requires an API token" icon={<Lock size={17} />}>
      <p role="alert" className="secondary-text text-sm leading-6">
        {desktop
          ? "The desktop app sent no accepted token. Quit it, set EVENTFORGE_API_TOKEN to the control plane’s token, and start it again."
          : "It was started with EVENTFORGE_API_TOKEN, and a browser cannot send that token. Use the EventForge desktop app, started with the same EVENTFORGE_API_TOKEN, or restart the control plane without it."}
      </p>
    </Panel>
  );
}
