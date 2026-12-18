import { Tooltip as MantineTooltip, type TooltipProps as MantineTooltipProps } from "@mantine/core";

export type TooltipProps = Pick<MantineTooltipProps, "children" | "label">;

export function Tooltip({ children, label }: TooltipProps) {
  return <MantineTooltip label={label} position="top" offset={6} openDelay={150} closeDelay={120} multiline
    floatingStrategy="fixed" zIndex={1000} transitionProps={{ duration: 0 }}
    events={{ hover: true, focus: true, touch: false }} classNames={{ tooltip: "dakia-tooltip" }}>
    {children}
  </MantineTooltip>;
}
