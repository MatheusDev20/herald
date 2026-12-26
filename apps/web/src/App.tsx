import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink, Route, Routes } from 'react-router';
import { api, type User } from './api';
import { ApiKeys } from './ApiKeys';
import { Limits } from './Limits';
import { Messages } from './Messages';
import { SignIn } from './SignIn';

const pages = [
  { path: '/', name: 'Messages' },
  { path: '/api-keys', name: 'API keys' },
  { path: '/limits', name: 'Limits' },
];

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, staleTime: Infinity });

  if (me.data) return <Dashboard user={me.data} />;
  if (me.data === null) return <SignIn />;
  if (me.isPending) return null;
  return (
    <main className="mx-auto max-w-sm px-4 py-24">
      <p role="alert">{me.error?.message}</p>
      <button className="mt-4 text-accent underline" onClick={() => me.refetch()}>
        Try again
      </button>
    </main>
  );
}

function Dashboard({ user }: { user: User }) {
  const client = useQueryClient();
  const signOut = useMutation({
    mutationFn: api.signOut,
    onSuccess: () => {
      // Don't leave this tenant's messages in memory for whoever signs in next.
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
      client.setQueryData(['me'], null);
    },
  });

  return (
    <div className="min-h-screen md:flex">
      <aside className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-panel p-4 md:sticky md:top-0 md:h-screen md:w-56 md:shrink-0 md:flex-col md:items-stretch md:border-r md:border-b-0">
        <div>
          <div className="text-lg font-semibold text-accent">Herald</div>
          <div className="text-sm break-words">{user.tenantName}</div>
        </div>
        <nav className="flex gap-1 md:mt-4 md:flex-col">
          {pages.map(({ path, name }) => (
            <NavLink
              key={path}
              to={path}
              end
              className="rounded px-3 py-1.5 text-sm hover:bg-page aria-[current=page]:bg-page aria-[current=page]:font-medium aria-[current=page]:text-accent"
            >
              {name}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto text-sm md:mt-auto md:ml-0">
          <div className="break-all text-muted">{user.email}</div>
          <button
            className="text-accent hover:underline"
            disabled={signOut.isPending}
            onClick={() => signOut.mutate()}
          >
            {signOut.isError ? 'Sign out failed, try again' : 'Sign out'}
          </button>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-5xl min-w-0 px-4 py-8 md:px-8">
        <Routes>
          <Route path="/" element={<Messages />} />
          <Route path="/api-keys" element={<ApiKeys />} />
          <Route path="/limits" element={<Limits />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
