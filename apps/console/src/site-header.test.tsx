import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SiteHeader } from "./LandingPage";

vi.mock("./analytics", () => ({ captureEvent: vi.fn() }));

afterEach(() => document.body.replaceChildren());

function render() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  act(() =>
    createRoot(container).render(
      <SiteHeader>
        <a href="#pricing">Pricing</a>
      </SiteHeader>,
    ),
  );
  return {
    button: container.querySelector<HTMLButtonElement>(".ef-nav-toggle")!,
    nav: container.querySelector("nav")!,
    link: container.querySelector<HTMLAnchorElement>('nav a[href="#pricing"]')!,
  };
}

it("starts closed and names the element it controls", () => {
  const { button, nav } = render();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.getAttribute("aria-controls")).toBe(nav.id);
  expect(nav.dataset.open).toBe("false");
});

it("opens from the button and closes on a link", () => {
  const { button, nav, link } = render();
  act(() => button.click());
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(nav.dataset.open).toBe("true");
  act(() => link.click());
  expect(nav.dataset.open).toBe("false");
});

it("closes on Escape and returns focus to the button", () => {
  const { button, nav, link } = render();
  act(() => button.click());
  link.focus();
  act(() => {
    link.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(nav.dataset.open).toBe("false");
  expect(document.activeElement).toBe(button);
});

it("keeps the links visible on a phone without scripting", () => {
  const css = readFileSync(resolve("src/styles.css"), "utf8");
  expect(css).not.toContain("nav > a:not(.ef-nav-console)");
  expect(css).toContain("@media (max-width: 620px) and (scripting: enabled)");
});
