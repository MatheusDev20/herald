import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { formatTime } from './format';

const REFRESH_MS = 3_000;

export function Limits() {
  const limits = useQuery({ queryKey: ['limits'], queryFn: api.limits, refetchInterval: REFRESH_MS });
  // All channels. Shared with the Messages page when it has no channel filter.
  const counts = useQuery({ queryKey: ['counts', undefined], queryFn: () => api.counts(), refetchInterval: REFRESH_MS });
  const error = limits.error ?? counts.error;

  return (
    <>
      <h1 className="text-xl font-semibold">Limits</h1>
      <p className="mt-1 max-w-prose text-sm text-muted">
        How much Herald handles for your company. Contact Herald to change a limit.
      </p>
      {error && (
        <p role="alert" className="mt-4 text-sm text-failed">
          Could not refresh: {error.message}
        </p>
      )}
      {limits.data && counts.data && (
        <div className="mt-4 divide-y divide-line rounded-lg border border-line bg-panel">
          <Limit
            name="Messages this week"
            used={limits.data.acceptedThisWeek}
            max={limits.data.maxWeekly}
            help={`Every message Herald accepts counts, even if it fails later. A batch that would go over this limit is rejected with status 429. Resets ${formatTime(limits.data.weekEndsAt)}.`}
          />
          <Limit
            name="Sending at once"
            used={counts.data.processing}
            max={limits.data.maxProcessing}
            help="When you reach this limit, your other messages wait their turn. None are lost."
          />
          <Limit
            name="Unfinished messages"
            used={counts.data.pending + counts.data.processing}
            max={limits.data.maxUnfinished}
            help="Messages accepted but not yet delivered or failed. A batch that would go over this limit is rejected with status 429, and your system can send it again later."
          />
        </div>
      )}
    </>
  );
}

function Limit({ name, used, max, help }: { name: string; used: number; max: number; help: string }) {
  const full = used >= max;
  return (
    <section className="p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="font-medium">{name}</h2>
        <p className="text-sm tabular-nums">
          {used.toLocaleString()} of {max.toLocaleString()}
          {full && <span className="text-processing"> · Limit reached</span>}
        </p>
      </div>
      <div aria-hidden className="mt-2 h-2 overflow-hidden rounded-full bg-page">
        <div
          className={`h-full rounded-full ${full ? 'bg-processing' : 'bg-accent'}`}
          style={{ width: `${Math.min(used / max, 1) * 100}%` }}
        />
      </div>
      <p className="mt-2 max-w-prose text-sm text-muted">{help}</p>
    </section>
  );
}
