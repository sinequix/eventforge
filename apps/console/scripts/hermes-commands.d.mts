import type { Plugin } from "vite";

export const HERMES_COMMANDS_SOURCE: string;
export function readHermesCommands(source: string): string[];
export function hermesCommandsPlugin(): Plugin;
