import { AlertIcon, CheckIcon, InfoIcon, XIcon } from "@primer/octicons-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconButton } from "./IconButton";

type ToastProps = {
  children?: string;
  announcementKey?: string;
  tone?: "info" | "success" | "error";
  actions?: ReactNode;
  dismiss?: { label: string; onClick: () => void };
  autoClose?: boolean;
  onFocusLost?: () => void;
};

const icons = { info: InfoIcon, success: CheckIcon, error: AlertIcon };
const autoCloseDelay = 7000;

export function Toast({ children, announcementKey, tone = "info", actions, dismiss, autoClose, onFocusLost }: ToastProps) {
  const [expired, setExpired] = useState<string>();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const focusedControl = useRef<HTMLElement>(null);
  const key = JSON.stringify([announcementKey, children, tone]);
  const message = expired === key ? undefined : children;
  const timed = Boolean(autoClose && message && !hovered && !focused);

  useEffect(() => {
    if (!timed) return;
    const timeout = window.setTimeout(() => setExpired(key), autoCloseDelay);
    return () => window.clearTimeout(timeout);
  }, [key, timed]);

  useLayoutEffect(() => {
    if (!focusedControl.current || focusedControl.current.isConnected) return;
    focusedControl.current = null;
    setFocused(false);
    if (document.activeElement === document.body) onFocusLost?.();
  });

  const Icon = icons[tone];
  const error = tone === "error";
  const status = !error ? message : undefined;
  const alert = error ? message : undefined;
  return (
    <div className="dakia-toast" data-tone={tone} data-empty={!message || undefined}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={event => {
        focusedControl.current = event.target;
        setFocused(true);
      }}
      onBlur={event => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        focusedControl.current = null;
        setFocused(false);
      }}>
      {message && <Icon size={16} className="dakia-toast-icon" aria-hidden="true" />}
      <div className="dakia-toast-body">
        {/* Keep both live regions mounted before a message arrives or changes urgency. */}
        <div className={status ? undefined : "dakia-sr-only"} role={status ? "status" : undefined} aria-live="polite" aria-atomic="true">
          {status && <span key={announcementKey}>{status}</span>}
        </div>
        <div className={alert ? undefined : "dakia-sr-only"} role={alert ? "alert" : undefined} aria-live="assertive" aria-atomic="true">
          {alert && <span key={announcementKey}>{alert}</span>}
        </div>
        {message && actions && <div className="dakia-toast-actions">{actions}</div>}
      </div>
      {message && dismiss && <IconButton label={dismiss.label} className="dakia-toast-dismiss" onClick={dismiss.onClick}><XIcon size={14} /></IconButton>}
    </div>
  );
}
