import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { formatTime, label } from './format';

export function Details({ id, refreshMs }: { id: string; refreshMs: number }) {
  const { data: message, error } = useQuery({
    queryKey: ['message', id],
    queryFn: () => api.message(id),
    // A delivered or failed message never changes again.
    refetchInterval: ({ state }) =>
      state.data && ['delivered', 'failed'].includes(state.data.status) ? false : refreshMs,
  });

  if (!message) return <p className="text-muted">{error ? error.message : 'Loading…'}</p>;

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section>
        <h2 className="font-medium">Delivery attempts</h2>
        {message.history.length === 0 && <p className="mt-2 text-muted">Not tried yet.</p>}
        <ol className="mt-2 space-y-2">
          {message.history.map((attempt) => (
            <li key={attempt.number} className="border-l-2 border-line pl-3">
              <div>
                {attempt.number}. {attempt.outcome ? label(attempt.outcome) : 'Sending'}
                <span className="ml-2 tabular-nums text-muted">{formatTime(attempt.startedAt)}</span>
              </div>
              {attempt.reason && (
                <div className="break-words whitespace-pre-wrap text-muted">{attempt.reason}</div>
              )}
            </li>
          ))}
        </ol>
        {message.nextAttemptAt && message.history.length > 0 && (
          <p className="mt-2 text-muted">Next attempt: {formatTime(message.nextAttemptAt)}</p>
        )}
      </section>
      <section className="min-w-0">
        <h2 className="font-medium">Payload</h2>
        <pre className="mt-2 max-h-64 overflow-auto rounded border border-line bg-panel p-3 text-xs">
          {JSON.stringify(message.payload, null, 2)}
        </pre>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted">Message ID</dt>
          <dd className="font-mono break-all">{message.id}</dd>
          <dt className="text-muted">Batch ID</dt>
          <dd className="font-mono break-all">{message.batchId}</dd>
        </dl>
      </section>
    </div>
  );
}
