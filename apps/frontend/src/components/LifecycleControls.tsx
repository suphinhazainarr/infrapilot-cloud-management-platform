import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, CheckCircle2, Clock3, LoaderCircle, LockKeyhole, Play, RotateCw, Square } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useLifecycle } from "@/hooks/useLifecycle";
import { actions, targetOf, type Action, type Outcome } from "@/lib/api/lifecycle";
import type { Resource } from "@/lib/api/resources";

const labels = { start: "Start", stop: "Stop", reboot: "Reboot" };
const icons = { start: Play, stop: Square, reboot: RotateCw };
const warnings = {
  ec2: {
    start: "Starting this instance may incur compute charges.",
    stop: "Stopping interrupts services. Unsaved work and data on instance store volumes can be lost.",
    reboot: "Restarting the operating system may temporarily interrupt hosted applications. A hard reboot is possible.",
  },
  rds: {
    start: "Database charges resume. Recovery can take minutes or hours.",
    stop: "Connections will close. Storage and backup costs continue. RDS automatically starts the database after seven consecutive days.",
    reboot: "Rebooting temporarily interrupts database service and may disconnect active database connections. Pending parameter changes may apply.",
  },
};
const caution = "The outcome is uncertain. Do not retry. Ask an administrator to investigate.";
const problems: Record<NonNullable<Outcome["problem"]>, string> = {
  expired: "Your session expired. Sign in again.",
  forbidden: "You do not have permission for this action.",
  unassigned: "This resource is unavailable or no longer assigned to you.",
  invalid: "The request could not be validated.",
  disabled: "Lifecycle actions are disabled.",
  ineligible: "The current resource state or configuration prevents this action.",
  busy: "Another operation may still be unresolved. Do not submit another request.",
  conflict: "This request conflicts with an existing operation. Contact an administrator.",
  unavailable: "The operation service is unavailable. " + caution,
  rejected: "AWS rejected this operation.",
  interrupted: "The connection was interrupted or timed out. " + caution,
  malformed: "The response could not be verified. " + caution,
  uncertain: caution,
};

function message({ status, problem }: Outcome, action: Action) {
  if (problem) return problems[problem];
  if (action === "reboot") {
    switch (status) {
      case "REQUESTED": return "Reboot requested.";
      case "IN_PROGRESS": return "Processing reboot request.";
      case "ACCEPTED": return "Reboot accepted by AWS. Completion has not been verified.";
      case "SUCCEEDED": return "Reboot completion verified.";
      case "FAILED": return "Reboot failed.";
      default: return "Reboot outcome uncertain. Do not retry. Ask an administrator to investigate.";
    }
  }
  switch (status) {
    case "REQUESTED": return "Request recorded. Execution has not been verified.";
    case "IN_PROGRESS": return "Request in progress. Completion has not been verified.";
    case "ACCEPTED": return "AWS accepted the request. Completion has not been verified.";
    case "SUCCEEDED": return "Completion verified. The expected infrastructure state was observed.";
    case "FAILED": return "The operation failed.";
    default: return caution;
  }
}

function Confirmation({ item, action, cancel, submit, restoreFocus }: {
  item: Resource; action: Action; cancel(): void; submit(): void; restoreFocus(): void;
}) {
  const { service, id } = targetOf(item);
  const ec2 = "instanceId" in item;
  const label = labels[action];
  const warningId = useId();
  const cancelButton = useRef<HTMLButtonElement>(null);
  const details = {
    Resource: ec2 ? item.name ?? id : id,
    ...(ec2 ? { "Instance ID": id } : {}),
    Type: ec2 ? "EC2 instance" : "RDS database",
    "Current state": ec2 ? item.state : item.status,
    Environment: item.environment,
    Region: item.region,
  };
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) cancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl bg-card p-5 shadow-xl sm:p-6"
          onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}
          onOpenAutoFocus={event => { event.preventDefault(); cancelButton.current?.focus(); }}>
          <Dialog.Title className="text-lg font-semibold">{label} {ec2 ? "EC2 instance" : "RDS database"}?</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">
            Confirm the target before submitting this request. Closing the page after submission cannot cancel an AWS operation.
          </Dialog.Description>
          <dl className="my-5 space-y-2 text-sm">
            {Object.entries(details).map(([name, value]) => (
              <div key={name} className="flex justify-between gap-4">
                <dt className="shrink-0 text-muted-foreground">{name}</dt>
                <dd className="text-right font-medium [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
          <p id={warningId} className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm leading-5 text-amber-950">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {warnings[service][action]}
          </p>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" ref={cancelButton} onClick={cancel}>Cancel</Button>
            <Button type="button" aria-describedby={warningId} className={action === "start" ? "" : "bg-red-700 hover:bg-red-800"}
              onClick={submit}>Confirm {label.toLowerCase()}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function LifecycleControls({ item, fresh }: { item: Resource; fresh: boolean }) {
  const { operation, permitted, available, rebootReason, confirm, recovery } = useLifecycle(item, fresh);
  const [selected, select] = useState<Action>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const { id } = targetOf(item);
  const warning = operation?.problem || operation?.status === "UNKNOWN" || operation?.status === "FAILED";
  const Icon = operation?.pending ? LoaderCircle : warning ? AlertTriangle :
    operation?.status === "SUCCEEDED" ? CheckCircle2 : operation ? Clock3 : LockKeyhole;
  const explanation = recovery === "revoked" ? "Access changed. Sign in again to verify your permissions."
    : recovery === "incomplete" ? "Operation recovery incomplete. Actions are locked. Reload to check again."
    : !permitted ? "Read-only access" : recovery === "checking" ? "Checking for pending operations..."
    : item.lifecycle?.busy === true ? "Resource busy. Actions are unavailable."
    : "No lifecycle actions available";
  const feedbackId = useId();
  const reasonId = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
      <div id={feedbackId} ref={feedback} tabIndex={-1} role="status" aria-atomic="true"
        className={`min-w-0 flex-1 basis-48 rounded text-xs leading-5 ${warning ? "text-amber-900" : "text-muted-foreground"}`}>
        {operation ? (
          <div className="flex items-start gap-2">
            <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${operation.pending ? "motion-safe:animate-spin" : ""}`} />
            <div className="min-w-0">
              <p><strong>{labels[operation.action]}</strong><span className="sr-only"> for {id}</span> &middot; {operation.pending ? "Submitting request..." : message(operation, operation.action)}</p>
              {operation.requestId && <p className="[overflow-wrap:anywhere]">Request ID <code>{operation.requestId}</code></p>}
              {operation.paused && <p>Tracking paused. Do not retry. Reload to check pending operations.</p>}
              {recovery === "incomplete" && <p>{explanation}</p>}
            </div>
          </div>
        ) : !available.length ? (
          <span className="flex items-center gap-2"><LockKeyhole aria-hidden="true" size={14} />{explanation}</span>
        ) : "Choose an action to review it."}
        {rebootReason && <p id={reasonId}>Reboot unavailable. {rebootReason}</p>}
      </div>
      <div role="group" aria-label={"Lifecycle actions for " + id} aria-describedby={feedbackId}
        aria-busy={!!operation?.pending} className="flex flex-wrap gap-2">
        {actions.map(action => {
          const Glyph = icons[action];
          return (
            <Button key={action} type="button" disabled={!available.includes(action)} size="sm" variant="outline"
              aria-describedby={action === "reboot" && rebootReason ? reasonId : undefined}
              aria-haspopup="dialog" onClick={event => { trigger.current = event.currentTarget; select(action); }}>
              <Glyph aria-hidden="true" />{labels[action]}
            </Button>
          );
        })}
      </div>
      {selected && available.includes(selected) && (
        <Confirmation item={item} action={selected}
          cancel={() => select(undefined)}
          restoreFocus={() => {
            if (!trigger.current || trigger.current.disabled) feedback.current?.focus();
            else trigger.current?.focus();
          }}
          submit={() => {
            select(undefined);
            trigger.current = null;
            confirm(selected);
          }} />
      )}
    </div>
  );
}
