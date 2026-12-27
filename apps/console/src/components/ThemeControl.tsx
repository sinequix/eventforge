import { useState } from "react";
import { Moon, Sun } from "lucide-react";
import { applyTheme, getInitialTheme, persistTheme, type Theme } from "../theme";

export function ThemeControl() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const change = (next: Theme) => {
    applyTheme(next);
    persistTheme(next);
    setTheme(next);
  };
  return (
    <div className="theme-control" role="group" aria-label="Color theme">
      <button
        type="button"
        className="theme-choice"
        aria-label="Use light theme"
        aria-pressed={theme === "light"}
        onClick={() => change("light")}
      >
        <Sun size={15} />
        <span className="hidden sm:inline">Light</span>
      </button>
      <button
        type="button"
        className="theme-choice"
        aria-label="Use dark theme"
        aria-pressed={theme === "dark"}
        onClick={() => change("dark")}
      >
        <Moon size={15} />
        <span className="hidden sm:inline">Dark</span>
      </button>
    </div>
  );
}
