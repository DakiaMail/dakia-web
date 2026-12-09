import { useEffect, useRef } from "react";
import { Bold, Italic, Underline, List, Undo2, Redo2 } from "@dakia/ui/icons";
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
export function RichEditor({
  initialHtml,
  onChange,
}: {
  initialHtml: string;
  onChange: (html: string, text: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<Squire | null>(null);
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
  return (
    <>
      <div className="format-bar" role="toolbar" aria-label="Text formatting">
        {([
          ["bold", "Bold", Bold],
          ["italic", "Italic", Italic],
          ["underline", "Underline", Underline],
          ["makeUnorderedList", "Bulleted list", List],
          ["undo", "Undo", Undo2],
          ["redo", "Redo", Redo2],
        ] as const).map(([command, label, Icon]) => (
          <button type="button" key={command} title={label} aria-label={label}
            onMouseDown={event => event.preventDefault()}
            onClick={() => editor.current?.[command]()}>
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
      <div
        ref={root}
        className="rich-editor"
        role="textbox"
        aria-label="Message"
        aria-multiline="true"
      />
    </>
  );
}
