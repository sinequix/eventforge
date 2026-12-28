import { useEffect, useRef } from "react";

const focusableSelector =
  "button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])";

// Open dialogs, oldest first. Only the newest one answers the keyboard, as when
// a code is asked for over an approval.
const open: object[] = [];

export function useDialog(onClose: () => void) {
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Runs once per opening: running it again on a rerender would move focus.
  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    const dialog = dialogRef.current;
    const self = {};
    open.push(self);
    const focusable = () =>
      Array.from(dialog?.querySelectorAll<HTMLElement>(focusableSelector) ?? []).filter(
        // Unselected tabs are buttons that Tab never reaches.
        (element) => element.tabIndex !== -1,
      );
    focusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (open.at(-1) !== self) return;
      if (event.key === "Escape") {
        event.preventDefault();
        // The dialog below must not see the same key once this one is gone.
        event.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusable();
      if (elements.length === 0) {
        event.preventDefault();
        dialog?.focus();
        return;
      }
      const first = elements[0];
      const last = elements.at(-1);
      // A decision disables the controls, which can leave focus outside them.
      const adrift = document.activeElement === dialog || !dialog?.contains(document.activeElement);
      if (event.shiftKey && (adrift || document.activeElement === first)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (adrift || document.activeElement === last)) {
        event.preventDefault();
        first?.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      open.splice(open.indexOf(self), 1);
      if (open.length === 0) document.body.style.overflow = "";
      previousFocus?.focus();
    };
  }, []);

  return dialogRef;
}
