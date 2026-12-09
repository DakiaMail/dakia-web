import type { ReactNode } from "react";

/** Feedback stays beside the operation, with its recovery action outside the live region. */
export function InlineNotice({ children, error = false, action }: {
  children: ReactNode; error?: boolean; action?: ReactNode;
}) {
  return <div className="dakia-inline-notice" data-error={error || undefined}>
    <span role={error ? "alert" : "status"}>{children}</span>
    {action}
  </div>;
}
