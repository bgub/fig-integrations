/** One token cache per auth session; never share it across requests or users. */
export function createConvexTokenFetcher(options: {
  initialToken?: string | null;
  fetchToken: () => Promise<string | null>;
}) {
  let token = options.initialToken ?? null;
  let generation = 0;
  let pending: Promise<string | null> | undefined;
  function expired() {
    if (!token) return true;
    try {
      const { exp } = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      return typeof exp === "number" && exp * 1000 <= Date.now() + 30_000;
    } catch {
      // Opaque tokens retain the existing contract; the server validates them.
      return false;
    }
  }
  return {
    fetchAccessToken({ forceRefreshToken = false } = {}) {
      if (token && !forceRefreshToken && !expired()) return Promise.resolve(token);
      if (pending) return pending;
      const current = generation;
      pending = options
        .fetchToken()
        .then(
          (value) => {
            if (current !== generation) return null;
            token = value;
            return value;
          },
          () => {
            if (current === generation) token = null;
            return null;
          },
        )
        .finally(() => {
          if (current === generation) pending = undefined;
        });
      return pending;
    },
    clear() {
      generation++;
      token = null;
      pending = undefined;
    },
  };
}
