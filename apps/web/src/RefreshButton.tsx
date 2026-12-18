import { Tooltip } from "@dakia/ui";
import { RefreshCw } from "@dakia/ui/icons";

export function RefreshButton({ updating, failed, status, onRefresh }: {
  updating: boolean;
  failed: boolean;
  status: string;
  onRefresh: () => void;
}) {
  return (
    <div className="header-refresh-control">
      <Tooltip label={status}><button
        className={`header-refresh${updating ? " is-updating" : ""}${failed ? " has-error" : ""}`}
        aria-label="Refresh mail"
        aria-description={status}
        onClick={onRefresh}
      >
        <RefreshCw size={17} aria-hidden="true" />
        {failed && <span className="refresh-error-mark" aria-hidden="true">!</span>}
      </button></Tooltip>
      <span className="sr-only" role="status">{updating || failed ? status : ""}</span>
    </div>
  );
}
