import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { ApiError } from './api';
import { App } from './App';
import './index.css';

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
  queryCache: new QueryCache({
    // The session ended while the page was open: go back to the sign-in form.
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) client.setQueryData(['me'], null);
    },
  }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
