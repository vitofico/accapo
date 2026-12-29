import { useEffect } from "react";

const APP_TITLE = "Accapo";

/** Name the page in the browser tab, its history and bookmarks while it is open. */
export function useDocumentTitle(page: string | undefined): void {
  useEffect(() => {
    document.title = page ? `${page} · ${APP_TITLE}` : APP_TITLE;
    return () => {
      document.title = APP_TITLE;
    };
  }, [page]);
}
