'use client';

import { useActionState } from 'react';
import type { ActionState } from '@/lib/actions';

/**
 * A small form wrapper around a server action that shows the action's success or error message inline.
 * `confirm` adds a required checkbox so destructive operations are never one click.
 */
export function ActionForm({
  action,
  children,
  submitLabel,
  danger,
  confirm,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  children?: React.ReactNode;
  submitLabel: string;
  danger?: boolean;
  confirm?: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {children}
      {confirm && (
        <label className="flex items-center gap-2 text-xs text-slate-600">
          <input type="checkbox" required /> {confirm}
        </label>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" className={danger ? 'btn-danger' : 'btn'} disabled={pending}>
          {pending ? 'Working…' : submitLabel}
        </button>
        {state.error && <span className="text-sm text-red-700">{state.error}</span>}
        {state.ok && <span className="text-sm text-emerald-700">{state.ok}</span>}
      </div>
    </form>
  );
}
