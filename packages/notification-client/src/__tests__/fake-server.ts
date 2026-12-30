import { KeycloakClientCredentialsTokenProvider } from '@aggregator-dpg/signalstack-writer/keycloak-token-provider';
import { NotificationClient } from '../client.js';

export const CLIENT_SECRET = 'client-secret-do-not-leak';

/** A scripted answer: a response, a thrown error, or a request that waits until it is aborted. */
export type Reply = Response | Error | 'hang';

export function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
}

/** An NS error in its problem+json shape: `error` verbatim beside the RFC 9457 fields. */
export function problem(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
): Response {
  return json(
    status,
    {
      ...extra,
      type: 'https://docs.bluedotseconomy.org/errors/x',
      title: 'Error',
      status,
      code: 'X',
      error,
    },
    'application/problem+json',
  );
}

export function accepted(status = 202, id = 'evt-1'): Response {
  return json(status, { notification_event_id: id, correlation_id: 'corr-1', status: 'accepted' });
}

/**
 * Keycloak and NS behind one fake `fetch`. Unscripted calls get a fresh token
 * (`token-<n>`) or a 202.
 */
export function fakeServer() {
  const tokenReplies: Reply[] = [];
  const notifyReplies: Reply[] = [];
  const notifyRequests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  let tokenCalls = 0;

  const fetchImpl: typeof fetch = async (input, init) => {
    const isToken = String(input).endsWith('/protocol/openid-connect/token');
    if (isToken) tokenCalls += 1;
    else
      notifyRequests.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });

    const reply = isToken
      ? (tokenReplies.shift() ??
        json(200, { access_token: `token-${tokenCalls}`, expires_in: 300 }))
      : (notifyReplies.shift() ?? accepted());
    if (reply instanceof Error) throw reply;
    if (reply === 'hang') {
      const signal = init?.signal;
      return new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    }
    return reply;
  };

  return {
    tokenReplies,
    notifyReplies,
    notifyRequests,
    tokenCalls: () => tokenCalls,
    client: (timeoutMs = 1_000, baseUrl = 'http://ns.test') =>
      new NotificationClient({
        baseUrl,
        tokens: new KeycloakClientCredentialsTokenProvider({
          baseUrl: 'http://keycloak.test',
          realm: 'bluedots',
          clientId: 'aggregator-notify',
          clientSecret: CLIENT_SECRET,
          fetchImpl,
          timeoutMs,
        }),
        fetchImpl,
        timeoutMs,
      }),
  };
}
