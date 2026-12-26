import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { formatTime } from './format';

export function ApiKeys() {
  const { data: keys, error } = useQuery({ queryKey: ['api-keys'], queryFn: api.apiKeys });

  return (
    <>
      <h1 className="text-xl font-semibold">API keys</h1>
      <p className="mt-1 max-w-prose text-sm text-muted">
        Your systems use these keys to send messages. The full key is shown only once, when it's
        created.
      </p>
      {error && (
        <p role="alert" className="mt-4 text-sm text-failed">
          {error.message}
        </p>
      )}
      {keys && (
        <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-panel">
          <table className="w-full text-left text-sm">
            <thead className="text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">Key</th>
                <th className="px-4 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => (
                <tr key={key.id} className="border-t border-line">
                  <td className="px-4 py-2 font-mono">{key.hint ?? 'herald_…'}</td>
                  <td className="px-4 py-2 whitespace-nowrap tabular-nums text-muted">
                    {formatTime(key.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
