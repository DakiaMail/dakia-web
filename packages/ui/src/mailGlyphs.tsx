import type { SVGProps } from "react";

type GlyphProps = SVGProps<SVGSVGElement> & { size?: number };

function Glyph({ size = 16, children, ...props }: GlyphProps) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{children}</svg>;
}

export function ComposeIcon(props: GlyphProps) {
  return <Glyph {...props}><path d="M7.25 3H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2V9"/><path d="m7 9 6-6" strokeWidth="2"/></Glyph>;
}
export function Underline(props: GlyphProps) {
  return <Glyph {...props}><path d="M4.5 2v5a3.5 3.5 0 0 0 7 0V2M3 14h10"/></Glyph>;
}
export function ClearFormatting(props: GlyphProps) {
  return <Glyph {...props}><path d="m2 9 6.5-6.5a1.5 1.5 0 0 1 2.1 0l3.4 3.4a1.5 1.5 0 0 1 0 2.1L8 14H5l-3-3a1.4 1.4 0 0 1 0-2ZM5 6l6 6M8 14h6"/></Glyph>;
}
export function ExpandFormatting(props: GlyphProps) {
  return <Glyph {...props}><path d="m3 4 4 4-4 4m6-8 4 4-4 4"/></Glyph>;
}
export function Keyboard(props: GlyphProps) {
  return <Glyph {...props}><rect x="1" y="3" width="14" height="10" rx="2"/><path d="M4 6h.5M7.75 6h.5M11.5 6h.5M5 10h6"/></Glyph>;
}
export function ReplyAll(props: GlyphProps) {
  return <Glyph {...props}><path d="m5 3-4 4 4 4m4-8L5 7l4 4M6 7h3c3 0 5 2 5 5"/></Glyph>;
}
export function Truck(props: GlyphProps) {
  return <Glyph {...props}><path d="M3 11H1V4h8v7H6m3-5h3l3 3v2h-1.5M9 11h1.5"/><circle cx="4.5" cy="11.5" r="1.5"/><circle cx="12" cy="11.5" r="1.5"/></Glyph>;
}
export function Plane(props: GlyphProps) {
  return <Glyph {...props}><path fill="currentColor" stroke="none" d="m8 1 1 1v4l6 4v1L9 9.5V13l2 1v1l-3-1-3 1v-1l2-1V9.5L1 11v-1l6-4V2z"/></Glyph>;
}
