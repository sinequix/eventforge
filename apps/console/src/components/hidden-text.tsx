/**
 * Bidirectional controls and zero-width characters. They can make text read
 * differently from what it contains. Written as escapes, so that this file holds
 * none of them.
 */
const HIDDEN = /([\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF])/;

export type HiddenCharacter = { line: number; column: number; code: string };

function codeOf(character: string): string {
  return `U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Where each one is, counting lines and characters from 1. */
export function findHidden(text: string): HiddenCharacter[] {
  return text
    .split("\n")
    .flatMap((content, index) =>
      Array.from(content).flatMap((character, column) =>
        HIDDEN.test(character)
          ? [{ line: index + 1, column: column + 1, code: codeOf(character) }]
          : [],
      ),
    );
}

/** The text with each one replaced by a visible marker, which also stops any reordering. */
export function revealHidden(text: string): string {
  return text
    .split(HIDDEN)
    .map((part, index) => (index % 2 ? `⟨${codeOf(part)}⟩` : part))
    .join("");
}

/** As `revealHidden`, with the markers highlighted. */
export function Revealed({ text }: { text: string }) {
  // Splitting on a captured group puts the matches at the odd positions.
  const parts = text.split(HIDDEN).map((part, index) =>
    index % 2 ? (
      <mark key={index} className="rounded px-1 font-semibold">
        ⟨{codeOf(part)}⟩
      </mark>
    ) : (
      part
    ),
  );
  return <>{parts}</>;
}

const LISTED = 10;

export function HiddenWarning({ fields }: { fields: Array<[string, string]> }) {
  const found = fields.flatMap(([name, text]) =>
    findHidden(text).map((item) => ({ name, ...item })),
  );
  if (found.length === 0) return null;
  return (
    <div role="alert" className="error-notice mt-4 rounded-lg px-4 py-3 text-sm">
      <p className="font-semibold">
        This proposal contains hidden characters, so it may not read as what it does. They are
        marked below.
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs">
        {found.slice(0, LISTED).map((item) => (
          <li key={`${item.name}-${item.line}-${item.column}`}>
            {item.name}, line {item.line}, character {item.column}: {item.code}
          </li>
        ))}
        {found.length > LISTED && <li>and {found.length - LISTED} more</li>}
      </ul>
    </div>
  );
}
