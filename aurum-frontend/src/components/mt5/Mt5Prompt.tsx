import { useEffect } from 'react';
import { useCanLinkMt5, useMt5ServerStatus } from '@/hooks/useMt5Link';
import { useMt5Store } from '@/stores/mt5Store';
import { Mt5AuthorizeDialog } from './Mt5AuthorizeDialog';

/**
 * Mounted once in the app layout: shows the authorisation pop-up after sign-in or when asked from the top bar, but only
 * when the backend has MT5 terminal slots to link an account with (never with the MetaApi cloud feed).
 */
export function Mt5Prompt() {
  const can = useCanLinkMt5();
  const status = useMt5ServerStatus(can);
  const available = can && status.data?.enabled === true;
  const ruledOut = !can || status.isError || (status.isSuccess && !status.data?.enabled);
  const open = useMt5Store((s) => s.promptOpen);
  const setOpen = useMt5Store((s) => s.setPromptOpen);
  // A pop-up requested at sign-in waits for the answer, then is dropped if there is nothing to link.
  useEffect(() => {
    if (ruledOut && open) setOpen(false);
  }, [ruledOut, open, setOpen]);
  if (!available) return null;
  return <Mt5AuthorizeDialog open={open} onClose={() => setOpen(false)} />;
}
