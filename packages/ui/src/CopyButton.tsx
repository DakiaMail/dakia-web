import { Check, Copy, X } from "./icons";
import { forwardRef, useEffect, useRef, useState } from "react";
import { Button, type ButtonProps } from "./Button";

export interface CopyButtonProps extends Omit<ButtonProps, "children" | "onClick" | "loading" | "leftSection" | "rightSection"> {
  value: string;
  children?: string;
}

export const CopyButton = forwardRef<HTMLButtonElement, CopyButtonProps>(function CopyButton(
  { value, children = value, className = "", disabled, title = "Copy", ...props }, ref,
) {
  const [state, setState] = useState<"idle" | "pending" | "copied" | "error">("idle");
  const request = useRef(0);
  useEffect(() => {
    setState("idle");
    return () => { request.current++; };
  }, [value]);
  useEffect(() => {
    if (state !== "copied") return;
    const duration = Number(getComputedStyle(document.documentElement).getPropertyValue("--ui-confirmation-duration")) || 1800;
    const timer = setTimeout(() => setState("idle"), duration);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy() {
    const token = ++request.current;
    setState("pending");
    try {
      await navigator.clipboard.writeText(value);
      if (token === request.current) setState("copied");
    } catch {
      if (token === request.current) setState("error");
    }
  }
  return <>
    <Button variant="secondary" {...props} ref={ref} className={`dakia-copy-button ${className}`} keepFocusable
      disabled={disabled || state === "pending"} aria-busy={state === "pending" || undefined} data-copy-state={state}
      title={state === "copied" ? "Copied" : state === "error" ? "Couldn’t copy. Try selecting the value." : title} onClick={() => void copy()}>
      {children}
      <span className="dakia-copy-icons" aria-hidden="true">
        <Copy data-icon="copy" aria-hidden="true" />
        <Check data-icon="copied" aria-hidden="true" />
        <X data-icon="error" aria-hidden="true" />
      </span>
    </Button>
    <span className="dakia-sr-only" role={state === "error" ? "alert" : "status"} aria-live={state === "error" ? "assertive" : "polite"} aria-atomic="true">{state === "copied" ? "Copied" : state === "error" ? "Couldn’t copy. Try selecting the value." : ""}</span>
  </>;
});
