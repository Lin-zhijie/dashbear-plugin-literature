import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { isImeComposing } from "./ime.js";

// Measure the reader itself: standalone navigation and host panels can both reduce its space.
export function useReaderList(view: string, label: string, options: {
  collapsed?: boolean;
  onCollapse?: (collapsed: boolean) => void;
  suspended?: boolean;
  resume?: () => void;
} = {}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const open = !options.suspended && (compact ? drawer : !(options.collapsed ?? collapsed));

  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => {
      if (node.clientWidth) setCompact(node.clientWidth < 850);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [view]);
  useLayoutEffect(() => { setDrawer(false); }, [view, compact]);
  useLayoutEffect(() => { if (options.suspended) setDrawer(false); }, [options.suspended]);
  useLayoutEffect(() => {
    if (open && document.activeElement === button.current) {
      panel.current?.focus({ preventScroll: true });
      panel.current?.querySelector(".literature-list-item.active")?.scrollIntoView({ block: "nearest" });
    }
  }, [open]);

  function show(next: boolean) {
    if (next && options.suspended) options.resume?.();
    if (compact) setDrawer(next);
    else (options.onCollapse ?? setCollapsed)(!next);
    if (!next) button.current?.focus({ preventScroll: true });
  }

  return {
    open,
    layout: { ref: root, "data-compact": compact },
    toggle: <button type="button" className="db-btn sm" ref={button}
      aria-expanded={open} aria-controls={id} title={(open ? "收起" : "展开") + label}
      onClick={() => show(!open)}>{label}</button>,
    close: <button type="button" className="db-icon-btn" aria-label={"收起" + label}
      title={"收起" + label} onClick={() => show(false)}>›</button>,
    panel: {
      id, ref: panel, hidden: !open, tabIndex: -1, "aria-label": label,
      onKeyDown(e: React.KeyboardEvent<HTMLElement>) {
        if (e.key !== "Escape" || isImeComposing(e)) return;
        e.preventDefault();
        e.stopPropagation();
        show(false);
      },
    },
    select() { if (compact) show(false); },
  };
}
