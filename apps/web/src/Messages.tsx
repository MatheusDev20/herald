import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { api, CHANNELS, type Channel, STATUSES, type Status } from './api';
import { Details } from './Details';
import { formatTime, label } from './format';

const REFRESH_MS = 3_000;

const dot: Record<Status, string> = {
  pending: 'bg-pending',
  processing: 'bg-processing',
  delivered: 'bg-delivered',
  failed: 'bg-failed',
};

export function Messages() {
  const [status, setStatus] = useState<Status>();
  const [channel, setChannel] = useState<Channel>();
  const [openId, setOpenId] = useState<string>();

  const counts = useQuery({
    queryKey: ['counts', channel],
    queryFn: () => api.counts(channel),
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
  });
  const list = useInfiniteQuery({
    queryKey: ['messages', status, channel],
    queryFn: ({ pageParam }) => api.messages(status, channel, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
  });

  const messages = list.data?.pages.flatMap((page) => page.messages) ?? [];
  const total = counts.data && STATUSES.reduce((sum, key) => sum + counts.data[key], 0);
  const error = list.error ?? counts.error;

  return (
    <>
      <h1 className="text-xl font-semibold">Messages</h1>

      <div role="group" aria-label="Filter by status" className="mt-4 flex flex-wrap gap-2">
        {[undefined, ...STATUSES].map((key) => (
          <button
            key={key ?? 'all'}
            aria-pressed={status === key}
            onClick={() => {
              setStatus(key);
              setOpenId(undefined);
            }}
            className="flex items-center gap-2 rounded border border-line bg-panel px-3 py-1.5 text-sm hover:border-accent aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
          >
            {key && <span className={`size-2 rounded-full ${dot[key]}`} />}
            {key ? label(key) : 'All'}
            <span className="tabular-nums text-muted">
              {(key ? counts.data?.[key] : total)?.toLocaleString() ?? '–'}
            </span>
          </button>
        ))}
      </div>

      <label className="mt-3 flex items-center gap-2 text-sm text-muted">
        Channel
        <select
          value={channel ?? ''}
          onChange={(event) => {
            setChannel(CHANNELS.find((key) => key === event.target.value));
            setOpenId(undefined);
          }}
          className="rounded border border-line bg-panel px-3 py-1.5 text-ink hover:border-accent"
        >
          <option value="">All</option>
          {CHANNELS.map((key) => (
            <option key={key} value={key}>
              {label(key)}
            </option>
          ))}
        </select>
      </label>

      {error && (
        <p role="alert" className="mt-4 text-sm text-failed">
          Could not refresh: {error.message}
        </p>
      )}

      {list.isSuccess && messages.length === 0 && (
        <p className="mt-6 rounded-lg border border-line bg-panel p-8 text-center text-muted">
          {status || channel
            ? `No ${[status, channel].filter(Boolean).join(' ')} messages.`
            : 'No messages yet. They appear here once your system submits a batch.'}
        </p>
      )}

      {messages.length > 0 && (
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-panel">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-muted">
              <tr>
                {['Recipient', 'Status', 'Channel', 'Attempts', 'Submitted'].map((heading) => (
                  <th key={heading} className="px-4 py-2 font-medium">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {messages.map((message) => {
                const open = message.id === openId;
                return (
                  <Fragment key={message.id}>
                    <tr className="border-t border-line first:border-t-0">
                      <td className="max-w-64 px-4 py-2">
                        <button
                          aria-expanded={open}
                          onClick={() => setOpenId(open ? undefined : message.id)}
                          className="block max-w-full truncate font-medium text-accent hover:underline"
                        >
                          {message.recipient}
                        </button>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap">
                        <span className={`mr-2 inline-block size-2 rounded-full ${dot[message.status]}`} />
                        {label(message.status)}
                        {message.failureCode && (
                          <span className="text-muted"> · {label(message.failureCode)}</span>
                        )}
                      </td>
                      <td className="px-4 py-2">{message.channel}</td>
                      <td className="px-4 py-2 tabular-nums">{message.attempts}</td>
                      <td className="px-4 py-2 whitespace-nowrap tabular-nums text-muted">
                        {formatTime(message.submittedAt)}
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={5} className="border-t border-line bg-page px-4 py-4">
                          <Details id={message.id} refreshMs={REFRESH_MS} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {list.hasNextPage && (
        <button
          className="mt-4 rounded border border-line bg-panel px-4 py-2 text-sm hover:border-accent disabled:opacity-60"
          disabled={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </>
  );
}
