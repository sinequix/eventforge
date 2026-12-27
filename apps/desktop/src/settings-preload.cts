// Runs the settings window. Nothing is exposed to the page, and the token only travels
// from the field to the main process. No import or export: see preload.cts.
{
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ipcRenderer } = require("electron") as typeof import("electron");

  type Answer = {
    view: {
      source: string;
      url: string;
      hasToken: boolean;
      tokenSaved: boolean;
      canSaveToken: boolean;
      problem?: string;
    };
    status: { state: string; message: string };
    note?: string;
    error?: string;
  };

  const element = (id: string) => document.getElementById(id) as HTMLElement;
  const input = (id: string) => element(id) as HTMLInputElement;

  const SOURCES: Record<string, string> = {
    environment:
      "Set by EVENTFORGE_API_URL or EVENTFORGE_API_TOKEN in the environment that started the app. " +
      "Saved settings are not used while either is set.",
    stored: "Saved on this computer.",
    default: "Using the default local address.",
  };

  function tokenHint(view: Answer["view"]): string {
    const storage = view.canSaveToken
      ? ""
      : " This system cannot encrypt, so a token is never saved.";
    if (!view.hasToken) return `No token in use.${storage}`;
    if (view.source === "environment") return "A token is in use, from the environment.";
    return view.tokenSaved
      ? "A token is saved. Leave the field empty to keep it."
      : `A token is in use until you quit.${storage}`;
  }

  function show(answer: Answer): void {
    const { view, status } = answer;
    const locked = view.source === "environment";
    element("source").textContent = SOURCES[view.source] ?? "";
    input("url").value = view.url;
    element("token-hint").textContent = tokenHint(view);
    for (const id of ["url", "token", "forget", "save"]) input(id).disabled = locked;
    element("status").textContent = status.message;
    element("status").dataset.state = status.state;
    element("note").textContent = answer.error ?? answer.note ?? view.problem ?? "";
  }

  async function call(channel: string, payload?: unknown): Promise<void> {
    element("status").textContent = "Checking…";
    try {
      show((await ipcRenderer.invoke(channel, payload)) as Answer);
    } catch {
      element("status").textContent = "The settings could not be read.";
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    element("form").addEventListener("submit", (event) => {
      event.preventDefault();
      const entered = {
        url: input("url").value,
        token: input("token").value,
        forgetToken: input("forget").checked,
      };
      // Cleared before the answer: the field is the only place the page holds it.
      input("token").value = "";
      input("forget").checked = false;
      void call("eventforge:settings:save", entered);
    });
    element("test").addEventListener("click", () => void call("eventforge:settings:read"));
    void call("eventforge:settings:read");
  });
}
