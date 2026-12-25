export type AccessResult = "authorized" | "expired" | "denied" | "unavailable" | "invalid";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasActiveProfile(body: unknown) {
  if (!body || typeof body !== "object" || !("user" in body)) return false;
  const user = body.user;
  return !!user && typeof user === "object" && "id" in user && typeof user.id === "string" &&
    uuid.test(user.id) && "status" in user && user.status === "ACTIVE";
}

export async function checkApplicationAccess(token: string, signal: AbortSignal): Promise<AccessResult> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  let response: Response;
  try {
    response = await fetch("/api/v1/users/me", {
      headers: { Authorization: `Bearer ${token}` },
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: requestSignal,
    });
  } catch {
    return "unavailable";
  }

  switch (response.status) {
    case 401: return "expired";
    case 403: return "denied";
    case 503: return "unavailable";
    case 200:
      try {
        return hasActiveProfile(await response.json()) ? "authorized" : "invalid";
      } catch (error) {
        // A connection can drop after the response headers have arrived.
        return requestSignal.aborted || error instanceof TypeError ? "unavailable" : "invalid";
      }
    default: return "invalid";
  }
}
