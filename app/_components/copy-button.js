"use client";

import { useState } from "react";

// Copies the text of the element with the given id. Falls back to selecting
// the text when the clipboard is unavailable (for example over plain HTTP).
export function CopyButton({ targetId, label = "Copy", copied = "Copied.", fallback = "Press Ctrl+C (or ⌘+C) to copy the selected text." }) {
  const [status, setStatus] = useState("");
  async function copy() {
    const element = document.getElementById(targetId);
    if (!element) return;
    const text = "value" in element ? element.value : element.textContent;
    try {
      await navigator.clipboard.writeText(text);
      setStatus(copied);
    } catch {
      element.focus();
      if (typeof element.select === "function") element.select();
      setStatus(fallback);
    }
  }
  return (
    <span className="copy">
      <button type="button" onClick={copy}>{label}</button>
      <span className="copy-status" role="status" aria-live="polite">{status}</span>
    </span>
  );
}
