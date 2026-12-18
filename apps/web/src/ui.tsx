import { CompactDialog as UICompactDialog, IconButton, Toast, type CompactDialogProps } from "@dakia/ui";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "@dakia/ui/icons";
import { createContext, useContext, useRef, useState, type DragEventHandler, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { plainKey } from "./keyboard";
import { useReloadGuard } from "./AppUpdate";
import { useBackLayer } from "./appHistory";

export const ToastStack = createContext<HTMLElement | null>(null);

function restoreDialogFocus(original: HTMLElement | null, scrollToOriginal: boolean) {
  if (scrollToOriginal && original?.isConnected) original.scrollIntoView({ block: "nearest" });
  const bounds = original?.getBoundingClientRect();
  if (original && original !== document.body && original.isConnected && bounds && bounds.width > 0 && bounds.height > 0 && bounds.right > 0 && bounds.left < innerWidth && bounds.bottom > 0 && bounds.top < innerHeight && !original.matches(":disabled,[inert]")) original.focus();
  else document.querySelector<HTMLElement>('.workspace-view #workspace-accounts, .app.reading .reader, .mailbox .message-list[tabindex], .mailbox')?.focus();
}

export function CompactDialog({ restoreFocus, ...props }: Omit<CompactDialogProps, "onCloseAutoFocus"> & {
  restoreFocus?: () => HTMLElement | null;
}) {
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  useReloadGuard();
  useBackLayer(props.onClose);
  return <UICompactDialog {...props} onCloseAutoFocus={() => restoreDialogFocus(restoreFocus?.() ?? returnFocus.current, !!restoreFocus)} />;
}

export function Modal({
  title,
  children,
  onClose,
  wide = false,
  className = "",
  initialFocus,
  restoreFocus,
  onDragOverCapture,
  onDropCapture,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void | boolean | Promise<void | boolean>;
  wide?: boolean;
  className?: string;
  initialFocus?: string;
  onDragOverCapture?: DragEventHandler<HTMLDivElement>;
  onDropCapture?: DragEventHandler<HTMLDivElement>;
  restoreFocus?: () => HTMLElement | null;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [toastStack, setToastStack] = useState<HTMLDivElement | null>(null);
  const returnFocus = useRef(document.activeElement as HTMLElement | null);
  useReloadGuard();
  useBackLayer(onClose);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          aria-describedby={undefined}
          ref={content}
          onDragOverCapture={onDragOverCapture}
          onDropCapture={onDropCapture}
          className={`dialog ${wide ? "wide" : ""} ${className}`}
          onOpenAutoFocus={event => {
            const target = initialFocus ? content.current?.querySelector<HTMLElement>(initialFocus) : null;
            if (target && !target.matches(":disabled")) { event.preventDefault(); target.focus(); }
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            requestAnimationFrame(() => restoreDialogFocus(restoreFocus?.() ?? returnFocus.current, !!restoreFocus));
          }}
          onEscapeKeyDown={(event) => {
            // Radix listens in document capture, before recipient input handlers.
            // Nested dialogs and recipient suggestions dismiss before their enclosing draft.
            if ((globalThis.CSS?.supports?.("selector(:open)") && event.target instanceof Element && event.target.closest("select")?.matches(":open")) ||
              (event.target instanceof Element && event.target.closest('dialog[open], [data-dakia-date-time], [data-dakia-menu-root], [aria-haspopup="menu"][aria-expanded="true"]')) || !plainKey(event) || event.repeat ||
              (event.target instanceof Element && event.target.matches(
                '[aria-autocomplete="list"][aria-expanded="true"]',
              ))) event.preventDefault();
          }}
        >
          <header>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close">
                <X size={14} />
              </IconButton>
            </Dialog.Close>
          </header>
          <ToastStack.Provider value={toastStack}>
            {children}
            <div className="dakia-toast-stack dialog-toast-stack" ref={setToastStack} />
          </ToastStack.Provider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function ErrorToast({ error, context, actions, onFocusLost }: {
  error: unknown;
  context?: string;
  actions?: ReactNode;
  onFocusLost?: () => void;
}) {
  const stack = useContext(ToastStack);
  const message = error ? (error instanceof Error ? error.message : String(error)) : undefined;
  const toast = <Toast tone="error" actions={actions} onFocusLost={onFocusLost}>
    {message && context ? `${context}: ${message}` : message}
  </Toast>;
  return stack ? createPortal(toast, stack) : toast;
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}
