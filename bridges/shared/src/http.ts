import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import type { BridgeAttachment, BridgeChannel, BridgeConfig, OutboundPayload } from './types.js';
import type { SessionStore } from './store.js';
import type { ZammadClient } from './zammad.js';

export type SendToMessenger = (
  externalChatId: string,
  text: string,
  attachments?: BridgeAttachment[],
) => Promise<void>;

function asId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) return Number(value);
  return null;
}

function extractTicketId(payload: OutboundPayload): number | null {
  return asId(payload.ticket_id) ?? asId(payload.ticket?.id);
}

function extractArticle(payload: OutboundPayload): OutboundPayload['article'] | undefined {
  if (payload.article && typeof payload.article === 'object') {
    return payload.article;
  }
  return undefined;
}

function isAgentPublicReply(article: NonNullable<OutboundPayload['article']>): boolean {
  const internal = article.internal as unknown;
  if (internal === true || internal === 'true') return false;
  const sender = (article.sender ?? '').toLowerCase();
  if (sender && sender !== 'agent') return false;
  const hasBody = Boolean(article.body && article.body.trim());
  const hasAttachments = Boolean(article.attachments?.length);
  return hasBody || hasAttachments;
}

export function createBridgeApp(params: {
  config: BridgeConfig;
  store: SessionStore;
  zammad: ZammadClient;
  sendToMessenger: SendToMessenger;
  pathPrefix?: string;
}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  const prefix = normalizePrefix(params.pathPrefix ?? process.env.HTTP_PATH_PREFIX ?? '');

  const health = async (_req: Request, res: Response) => {
    try {
      await params.store.ping();
      res.json({ ok: true, channel: params.config.channel });
    } catch (error) {
      res.status(503).json({ ok: false, error: String(error) });
    }
  };

  app.get(`${prefix}/health`, health);
  if (prefix) {
    app.get('/health', health);
  }

  const outboundHandler = async (req: Request, res: Response) => {
    const secret = req.header('x-bridge-secret') ?? req.query.secret;
    if (secret !== params.config.outboundSecret) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    const payload = req.body as OutboundPayload;
    let article = extractArticle(payload);
    if (!article || !isAgentPublicReply(article)) {
      res.json({ skipped: true, reason: 'not_agent_public_article' });
      return;
    }

    const prefs = article.preferences ?? {};
    const channelPref = prefs.bridge_channel;
    if (channelPref && channelPref !== params.config.channel) {
      res.json({ skipped: true, reason: 'other_channel' });
      return;
    }

    const ticketId = extractTicketId(payload);
    if (!ticketId) {
      res.status(400).json({ error: 'missing_ticket_id' });
      return;
    }

    let externalId =
      typeof prefs.bridge_external_id === 'string' ? prefs.bridge_external_id : null;
    if (!externalId) {
      externalId = await params.store.getExternalId(ticketId);
    }
    if (!externalId) {
      res.json({ skipped: true, reason: 'no_external_mapping' });
      return;
    }

    // Enrich attachments if webhook only sent metadata / ids
    if (article.id && (!article.attachments || article.attachments.some((a) => !a.filename))) {
      try {
        const full = await params.zammad.getArticle(article.id);
        article = { ...article, attachments: full.attachments ?? article.attachments };
      } catch (error) {
        console.warn(`[${params.config.channel}] getArticle failed`, error);
      }
    }

    const files: BridgeAttachment[] = [];
    if (article.id && article.attachments?.length) {
      for (const meta of article.attachments) {
        if (!meta.id) continue;
        try {
          files.push(await params.zammad.downloadAttachment(ticketId, article.id, meta.id));
        } catch (error) {
          console.error(`[${params.config.channel}] attachment download failed`, meta.id, error);
        }
      }
    }

    try {
      const text = article.body ? stripHtml(article.body) : '';
      await params.sendToMessenger(externalId, text, files);
      res.json({ ok: true, ticketId, externalId, attachments: files.length });
    } catch (error) {
      console.error(`[${params.config.channel}] outbound send failed`, error);
      res.status(502).json({ error: 'send_failed', detail: String(error) });
    }
  };

  // Outbound-эндпоинт доступен только по голому пути внутри platform_network;
  // публичный префикс /bridges/<channel>/* его не проксирует.
  app.post('/internal/zammad-outbound', outboundHandler);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(`[${params.config.channel}] unhandled`, err);
    res.status(500).json({ error: 'internal' });
  });

  return app;
}

/**
 * Приложение для незаконфигурированного моста: процесс живёт, health и все
 * запросы отвечают 503 с перечнем недостающих ENV (без значений секретов).
 * Так отсутствие токена канала не превращается в crash-loop контейнера.
 */
export function createNotConfiguredApp(params: {
  channel: BridgeChannel;
  missing: string[];
  pathPrefix?: string;
}): Express {
  const app = express();
  app.disable('x-powered-by');
  const prefix = normalizePrefix(params.pathPrefix ?? '');
  const respond = (_req: Request, res: Response) => {
    res.status(503).json({
      ok: false,
      channel: params.channel,
      error: 'not_configured',
      missing: params.missing,
    });
  };
  app.get(`${prefix}/health`, respond);
  if (prefix) {
    app.get('/health', respond);
  }
  app.use(respond);
  return app;
}

export function startNotConfiguredBridge(params: {
  channel: BridgeChannel;
  missing: string[];
  port: number;
  pathPrefix?: string;
}): void {
  const app = createNotConfiguredApp(params);
  app.listen(params.port, () => {
    console.error(
      `[${params.channel}] bridge disabled: missing required env: ${params.missing.join(', ')}`,
    );
  });
}

function normalizePrefix(prefix: string): string {
  if (!prefix || prefix === '/') return '';
  return prefix.startsWith('/') ? prefix.replace(/\/$/, '') : `/${prefix.replace(/\/$/, '')}`;
}

export function stripHtml(input: string): string {
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

export async function downloadUrl(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ data: Buffer; mimeType: string; filename?: string }> {
  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`download ${url} → ${response.status}`);
  }
  const mimeType = (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim();
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename\*?=(?:UTF-8''|")?([^\";]+)/i.exec(disposition);
  const filename = match ? decodeURIComponent(match[1].replace(/"/g, '')) : undefined;
  return { data: Buffer.from(await response.arrayBuffer()), mimeType, filename };
}
