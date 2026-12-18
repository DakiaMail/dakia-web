import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Button, Toast, Tooltip } from "@dakia/ui";
import {
  Bold, ClearFormatting, ExpandFormatting, Italic, Link, List, ListOrdered,
  Quote, Redo2, Strikethrough, Underline, Undo2,
} from "@dakia/ui/icons";
import Squire from "squire-rte";
import DOMPurify from "dompurify";

export function sanitizeAuthored(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      "div",
      "p",
      "br",
      "b",
      "strong",
      "i",
      "em",
      "u",
      "s",
      "a",
      "ul",
      "ol",
      "li",
      "blockquote",
      "pre",
      "code",
    ],
    ALLOWED_ATTR: ["href", "dir"],
    ALLOW_DATA_ATTR: false,
  });
}

function linkAddress(value: string) {
  const address = value.trim();
  if (!address) return;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(address) ? address : `https://${address}`);
    if (["http:", "https:"].includes(url.protocol)) return url.href;
    if (["mailto:", "tel:"].includes(url.protocol) && url.pathname) return url.href;
  } catch {
    return;
  }
}

function LinkDialog({ href, hasSelection, onApply, onClose }: {
  href: string;
  hasSelection: boolean;
  onApply: (href: string, text?: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const addressField = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(href);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const titleId = useId();
  const errorId = useId();
  useLayoutEffect(() => {
    dialog.current?.showModal();
    addressField.current?.select();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = linkAddress(address);
    if (!url) {
      setInvalid(true);
      addressField.current?.focus();
      return;
    }
    onApply(url, text.trim() || address.trim());
  }

  return (
    <dialog ref={dialog} className="compose-link-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.repeat || event.nativeEvent.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}>
      <h2 id={titleId}>{href ? "Edit link" : "Add link"}</h2>
      <form onSubmit={submit}>
        <label>
          Link address
          <input ref={addressField} inputMode="url" autoCapitalize="none" spellCheck={false}
            autoFocus value={address} aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={event => { setAddress(event.target.value); setInvalid(false); }} />
        </label>
        {!hasSelection && <label>
          Display text (optional)
          <input value={text} onChange={event => setText(event.target.value)} />
        </label>}
        <div className="compose-link-actions">
          {href && <Button type="button" variant="tertiary" onClick={() => onApply("")}>Remove link</Button>}
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">{href ? "Save link" : "Insert link"}</Button>
        </div>
      </form>
      <div id={errorId}><Toast tone="error">{invalid ? "Enter a valid link address." : undefined}</Toast></div>
    </dialog>
  );
}

export function RichEditor({
  initialHtml,
  onChange,
}: {
  initialHtml: string;
  onChange: (html: string, text: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<Squire | null>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const [link, setLink] = useState<{ range: Range; href: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    if (!root.current) return;
    const instance = new Squire(root.current, {
      blockTag: "DIV",
      sanitizeToDOMFragment: (html) =>
        DOMPurify.sanitize(sanitizeAuthored(html), {
          RETURN_DOM_FRAGMENT: true,
        }),
    });
    instance.setHTML(sanitizeAuthored(initialHtml));
    editor.current = instance;
    instance.addEventListener("input", () =>
      change.current(
        sanitizeAuthored(instance.getHTML()),
        root.current?.innerText || "",
      ),
    );
    return () => {
      editor.current = null;
      instance.destroy();
    };
  }, []);

  function openLink() {
    const range = editor.current?.getSelection().cloneRange();
    if (!range) return;
    const node = range.commonAncestorContainer;
    const anchor = (node instanceof Element ? node : node.parentElement)?.closest("a[href]");
    if (anchor) range.selectNodeContents(anchor);
    setLink({ range, href: anchor?.getAttribute("href") || "" });
  }

  function closeLink(href?: string, text?: string) {
    const instance = editor.current;
    setLink(null);
    requestAnimationFrame(() => {
      if (!instance || editor.current !== instance || !link) return;
      instance.setSelection(link.range);
      if (href === undefined) {
        linkButton.current?.focus();
        return;
      }
      instance.focus();
      if (!href) instance.removeLink();
      else if (!link.range.collapsed) {
        instance.makeLink(href);
        const end = instance.getSelection().cloneRange();
        end.collapse(false);
        const node = end.endContainer;
        const anchor = (node instanceof Element ? node : node.parentElement)?.closest("a");
        if (anchor) {
          const tail = end.cloneRange();
          tail.setEndAfter(anchor);
          if (!tail.toString()) end.setStartAfter(anchor);
        }
        instance.setSelection(end);
      } else {
        const anchor = document.createElement("a");
        anchor.href = href;
        anchor.textContent = text || href;
        instance.insertHTML(anchor.outerHTML);
      }
    });
  }

  return (
    <>
      <div
        ref={root}
        className="rich-editor"
        role="textbox"
        aria-label="Message"
        aria-multiline="true"
      />
      <div className="format-bar" role="group" aria-label="Text formatting">
        {([
          ["bold", "Bold", Bold],
          ["italic", "Italic", Italic],
          ["underline", "Underline", Underline],
          ["makeUnorderedList", "Bulleted list", List],
        ] as const).map(([command, label, Icon]) => (
          <Tooltip label={label} key={command}><button type="button" aria-label={label}
            onMouseDown={event => event.preventDefault()}
            onClick={() => editor.current?.[command]()}>
            <Icon size={16} aria-hidden="true" />
          </button></Tooltip>
        ))}
        <Tooltip label="Add link"><button type="button" ref={linkButton} aria-label="Add link" aria-haspopup="dialog"
          onMouseDown={event => event.preventDefault()} onClick={openLink}>
          <Link size={16} aria-hidden="true" />
        </button></Tooltip>
        <Tooltip label="More formatting"><button type="button" className="format-toggle" aria-label="More formatting"
          aria-expanded={expanded} aria-controls={moreId}
          onMouseDown={event => event.preventDefault()} onClick={event => {
            if (expanded) event.currentTarget.focus();
            setExpanded(!expanded);
          }}>
          <ExpandFormatting size={16} aria-hidden="true" />
        </button></Tooltip>
        <div id={moreId} className="format-extra" inert={!expanded}>
          {([
            ["makeOrderedList", "Numbered list", ListOrdered],
            ["strikethrough", "Strikethrough", Strikethrough],
            ["increaseQuoteLevel", "Quote", Quote],
            ["removeAllFormatting", "Clear formatting", ClearFormatting],
            ["undo", "Undo", Undo2],
            ["redo", "Redo", Redo2],
          ] as const).map(([command, label, Icon]) => (
            <Tooltip label={label} key={command}><button type="button" aria-label={label}
              onMouseDown={event => event.preventDefault()}
              onClick={() => editor.current?.[command]()}>
              <Icon size={16} aria-hidden="true" />
            </button></Tooltip>
          ))}
        </div>
      </div>
      {link && <LinkDialog href={link.href} hasSelection={!link.range.collapsed}
        onApply={closeLink} onClose={() => closeLink()} />}
    </>
  );
}
