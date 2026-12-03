import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { toast, Toaster } from 'sonner';
import { App } from './App';
import { SavedToast } from './components/SavedToast';
import { ApiError } from './lib/api';
import { SessionProvider } from './lib/session';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
});

// "Saved" / "Deleted" confirmations pop up in the middle of the screen, where the user is looking;
// errors and warnings stay in the corner so they never cover the form while it is being fixed.
const success = toast.success;
toast.success = (message, data) =>
  typeof message === 'string'
    ? toast.custom(() => <SavedToast message={message} />, { toasterId: 'center', duration: 2500, ...data })
    : success(message, { toasterId: 'center', duration: 2500, ...data });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <App />
      </SessionProvider>
      <Toaster position="bottom-right" richColors closeButton />
      <Toaster id="center" position="top-center" offset={{ top: 'calc(50vh - 32px)' }} mobileOffset={{ top: 'calc(50vh - 32px)' }} richColors />
    </QueryClientProvider>
  </StrictMode>,
);
