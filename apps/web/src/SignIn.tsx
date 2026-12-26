import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

const field = 'mt-1 block w-full rounded border border-line bg-page px-3 py-2';

export function SignIn() {
  const client = useQueryClient();
  const signIn = useMutation({
    mutationFn: (form: FormData) =>
      api.signIn(String(form.get('email')), String(form.get('password'))),
    onSuccess: () => client.invalidateQueries({ queryKey: ['me'] }),
  });

  return (
    <main className="mx-auto max-w-sm px-4 py-24">
      <h1 className="text-2xl font-semibold text-accent">Herald</h1>
      <p className="mt-1 text-muted">Sign in to see your company's messages.</p>
      <form
        className="mt-6 space-y-4 rounded-lg border border-line bg-panel p-6"
        onSubmit={(event) => {
          event.preventDefault();
          signIn.mutate(new FormData(event.currentTarget));
        }}
      >
        <label className="block text-sm font-medium">
          Email
          <input className={field} name="email" type="email" autoComplete="username" required autoFocus />
        </label>
        <label className="block text-sm font-medium">
          Password
          <input className={field} name="password" type="password" autoComplete="current-password" required />
        </label>
        {signIn.isError && (
          <p role="alert" className="text-sm text-failed">
            {signIn.error.message}
          </p>
        )}
        <button
          className="w-full rounded bg-accent px-3 py-2 font-medium text-on-accent hover:opacity-90 disabled:opacity-60"
          disabled={signIn.isPending}
        >
          {signIn.isPending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
