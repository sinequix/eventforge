// The one Codex install command. One line, so it works as pasted. The static
// files in public/ repeat it; install-command.test.ts keeps them equal.
export const CODEX_INSTALL_COMMAND =
  'codex mcp add eventforge --env EVENTFORGE_CODEX_WORKDIR="$PWD" -- npx -y --package github:sinequix/eventforge eventforge-mcp';
