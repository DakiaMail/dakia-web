import { Modal } from "@mantine/core";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./Button";

export interface CompactDialogProps {
  title: string;
  closeLabel?: string;
  children?: ReactNode;
  onClose: () => void | boolean | Promise<void | boolean>;
  onCloseAutoFocus?: () => void;
}

/** A centered modal for brief messages and their optional follow-up controls. Mount it while open. */
export function CompactDialog({ title, closeLabel = "Close", children, onClose, onCloseAutoFocus }: CompactDialogProps) {
  const opener = useRef(document.activeElement as HTMLElement | null);
  const restoreFocus = useRef(onCloseAutoFocus);
  const focusFrame = useRef(0);
  restoreFocus.current = onCloseAutoFocus;

  useEffect(() => {
    cancelAnimationFrame(focusFrame.current);
    return () => {
      focusFrame.current = requestAnimationFrame(() => {
        if (restoreFocus.current) restoreFocus.current();
        else if (opener.current?.isConnected) opener.current.focus();
      });
    };
  }, []);

  return <Modal.Root opened onClose={onClose} centered returnFocus={false} closeOnEscape={false}
    size={400} xOffset={16} yOffset={16} zIndex={20} transitionProps={{ duration: 0 }}
    classNames={{ inner: "dakia-compact-dialog-inner", content: "dakia-compact-dialog", overlay: "dakia-compact-dialog-overlay" }}>
    <Modal.Overlay />
    <Modal.Content onKeyDownCapture={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.keyCode === 229
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!(event.target instanceof Element) || event.target.closest('[role="dialog"]') !== event.currentTarget
        || event.target.closest('[data-dakia-menu-root], [role="menu"], [role="listbox"], [aria-expanded="true"]:is([aria-haspopup], [aria-autocomplete])')
        || (globalThis.CSS?.supports?.("selector(:open)") && event.target.closest("select")?.matches(":open"))) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>
      <header className="dakia-compact-dialog-header">
        <Modal.Title>{title}</Modal.Title>
        <Button data-autofocus variant="secondary" onClick={onClose}>{closeLabel}</Button>
      </header>
      {children != null && typeof children !== "boolean" && <div className="dakia-compact-dialog-body">{children}</div>}
    </Modal.Content>
  </Modal.Root>;
}
