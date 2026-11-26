import { request as localRequest } from "node:http";

const socketPath = "/run/vernatun-family/invites.sock";
export const dynamic = "force-dynamic";

async function forward(request: Request) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("tma ")) return new Response(null, { status: 401 });
  try {
    return await new Promise<Response>((resolve, reject) => {
      const upstream = localRequest({
        socketPath, path: "/invites", method: request.method,
        headers: { authorization }, signal: AbortSignal.timeout(5000),
      }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => { body += chunk; });
        response.on("error", reject);
        response.on("end", () => resolve(new Response(body, {
          status: response.statusCode ?? 503,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        })));
      });
      upstream.on("error", reject);
      upstream.end();
    });
  } catch {
    return Response.json({}, { status: 503 });
  }
}
export { forward as GET, forward as POST };
