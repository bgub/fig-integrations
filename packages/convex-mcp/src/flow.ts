import { ConvexError } from "convex/values";

// Bind a grant to one authorization attempt, including its PKCE challenge.
// Clients that omit the RFC 8707 resource are bound to the default resource.
export function authorizationFlow(oauthQuery: string, defaultResource: string) {
  if (oauthQuery.length > 16_000) throw new ConvexError("Authorization request too large");
  const p = new URLSearchParams(oauthQuery);
  const clientId = p.get("client_id");
  const challenge = p.get("code_challenge");
  const redirectUri = p.get("redirect_uri");
  const resources = p.getAll("resource");
  const resource = resources[0] ?? defaultResource;
  if (
    !clientId ||
    !challenge ||
    !redirectUri ||
    p.get("code_challenge_method") !== "S256" ||
    resources.length > 1 ||
    resource !== defaultResource
  )
    throw new ConvexError("Invalid authorization request");
  return {
    clientId,
    resource,
    scopes: (p.get("scope") ?? "").split(" ").filter(Boolean),
    flowKey: JSON.stringify([clientId, challenge, redirectUri, p.get("state"), resource]),
  };
}
