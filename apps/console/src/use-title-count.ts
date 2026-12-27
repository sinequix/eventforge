import { useEffect } from "react";

const COUNT = /^\(\d+\) /;

/**
 * Puts a count in front of the tab title. A hidden tab does not poll, so the
 * count there is the one from the last refresh.
 */
export function useTitleCount(count: number): void {
  useEffect(() => {
    const title = document.title.replace(COUNT, "");
    document.title = count > 0 ? `(${count}) ${title}` : title;
    return () => {
      document.title = title;
    };
  }, [count]);
}
