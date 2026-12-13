import { auth } from "#/lib/auth";
import { logWarn } from "#/lib/logger";
import { isPublicAuthPath } from "./auth-policy";

/** /api/auth/* の GET・POST 共通の入口。未審査の経路は公開しない。 */
export function handleAuthRequest(
	request: Request,
): Response | Promise<Response> {
	const path = new URL(request.url).pathname;
	if (isPublicAuthPath(path)) return auth.handler(request);
	logWarn("blocked auth endpoint", { method: request.method });
	return new Response("Not Found", { status: 404 });
}
