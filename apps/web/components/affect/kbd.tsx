"use client";

import { useSyncExternalStore, type ComponentPropsWithoutRef } from "react";

export type KbdPlatform = "mac" | "other";

export type KbdProps = ComponentPropsWithoutRef<"kbd"> & {
  keys?: string | readonly string[];
  size?: "sm" | "md";
  platform?: KbdPlatform;
};

export function Kbd({ keys, size = "sm", platform, className, children, ...rest }: KbdProps) {
  const detected = usePlatform();
  const os = platform === "mac" || platform === "other" ? platform : detected;
  const list = keys == null ? [] : (typeof keys === "string" ? [keys] : [...keys]).filter((k) => typeof k === "string" && k.trim() !== "");
  const parts = list.map((k) => describe(k, os));

  if (!parts.length && (children == null || children === false || children === "")) return null;

  return (
    <kbd
      className={["ui-kbdc", className].filter(Boolean).join(" ")}
      data-size={size === "md" ? "md" : "sm"}
      data-os={os}
      {...rest}
    >
      {parts.length ? (
        <>
          <span className="ui-kbdc__keys" aria-hidden="true">
            {parts.map((p, i) => (
              <span key={i} className="ui-kbdc__key" data-glyph={p.glyph ? "" : undefined}>
                {p.label}
              </span>
            ))}
          </span>
          <span className="ui-kbdc__sr">{parts.map((p) => p.spoken).join(" ")}</span>
        </>
      ) : (
        children
      )}
    </kbd>
  );
}

type Named = { mac: string; other: string; spoken: [mac: string, other: string]; glyph?: boolean };

const NAMED: Record<string, Named> = {
  mod: { mac: "⌘", other: "Ctrl", spoken: ["Command", "Control"], glyph: true },
  cmd: { mac: "⌘", other: "⌘", spoken: ["Command", "Command"], glyph: true },
  ctrl: { mac: "⌃", other: "Ctrl", spoken: ["Control", "Control"], glyph: true },
  alt: { mac: "⌥", other: "Alt", spoken: ["Option", "Alt"], glyph: true },
  shift: { mac: "⇧", other: "Shift", spoken: ["Shift", "Shift"], glyph: true },
  enter: { mac: "↵", other: "Enter", spoken: ["Return", "Enter"], glyph: true },
  esc: { mac: "Esc", other: "Esc", spoken: ["Escape", "Escape"] },
  tab: { mac: "Tab", other: "Tab", spoken: ["Tab", "Tab"] },
  space: { mac: "Space", other: "Space", spoken: ["Space", "Space"] },
  backspace: { mac: "⌫", other: "Backspace", spoken: ["Delete", "Backspace"], glyph: true },
  delete: { mac: "⌦", other: "Del", spoken: ["Forward delete", "Delete"], glyph: true },
  up: { mac: "↑", other: "↑", spoken: ["Up arrow", "Up arrow"], glyph: true },
  down: { mac: "↓", other: "↓", spoken: ["Down arrow", "Down arrow"], glyph: true },
  left: { mac: "←", other: "←", spoken: ["Left arrow", "Left arrow"], glyph: true },
  right: { mac: "→", other: "→", spoken: ["Right arrow", "Right arrow"], glyph: true },
  pageup: { mac: "PgUp", other: "PgUp", spoken: ["Page up", "Page up"] },
  pagedown: { mac: "PgDn", other: "PgDn", spoken: ["Page down", "Page down"] },
  home: { mac: "Home", other: "Home", spoken: ["Home", "Home"] },
  end: { mac: "End", other: "End", spoken: ["End", "End"] },
};

const ALIAS: Record<string, string> = {
  command: "cmd", meta: "cmd", "⌘": "cmd", control: "ctrl", option: "alt", opt: "alt", return: "enter", escape: "esc",
  del: "delete", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right", pgup: "pageup", pgdn: "pagedown",
};

const SPOKEN: Record<string, string> = {
  ".": "Period", ",": "Comma", "/": "Slash", "\\": "Backslash", "?": "Question mark", "[": "Left bracket",
  "]": "Right bracket", "-": "Minus", "+": "Plus", "=": "Equals", ";": "Semicolon", "'": "Quote", "`": "Backtick",
};

const describe = (raw: string, os: KbdPlatform) => {
  const key = raw.trim();
  const id = ALIAS[key.toLowerCase()] ?? key.toLowerCase();
  const named = NAMED[id];
  if (named) {
    const mac = os === "mac";
    const label = mac ? named.mac : named.other;
    return { label, spoken: named.spoken[mac ? 0 : 1], glyph: !!named.glyph && label.length === 1 };
  }

  const label = key.length === 1 ? key.toUpperCase() : key;
  return { label, spoken: SPOKEN[key] ?? label, glyph: false };
};

const noop = () => () => {};
const isMac = () => {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform || nav.platform || nav.userAgent || "");
};

const usePlatform = (): KbdPlatform => (useSyncExternalStore(noop, isMac, () => false) ? "mac" : "other");
