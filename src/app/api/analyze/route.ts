import Anthropic from '@anthropic-ai/sdk';
import { getSystemPrompt, type Action, type Language } from '@/lib/prompts';

const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});

export async function POST(req: Request) {
  let body: { code?: string; action?: string; language?: string };
  try {
    body = await req.json();
  } catch {
    return new Response('Invalid JSON body', { status: 400 });
  }

  const { code, action, language } = body;

  if (!code?.trim()) {
    return new Response('No code provided', { status: 400 });
  }

  const validActions: Action[] = ['explain', 'visualize', 'debug'];
  if (!action || !validActions.includes(action as Action)) {
    return new Response('Invalid action. Must be: explain, visualize, or debug', { status: 400 });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return new Response(
      'ANTHROPIC_API_KEY is not set. Add it to .env.local and restart the dev server.',
      { status: 500 }
    );
  }

  const systemPrompt = getSystemPrompt(action as Action, (language ?? 'TypeScript') as Language);
  const langLabel = language ?? 'TypeScript';

  const encoder = new TextEncoder();
  const transformStream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = transformStream.writable.getWriter();

  // Run the Anthropic streaming call asynchronously — don't await here
  (async () => {
    try {
      // Cast thinking type — SDK @0.51 types don't include 'adaptive' yet,
      // but the API and runtime support it on claude-opus-4-6
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const thinkingParam = { type: 'adaptive' } as unknown as { type: 'enabled'; budget_tokens: number };

      const stream = client.messages.stream({
        model: 'claude-opus-4-6',
        max_tokens: 8192,
        thinking: thinkingParam,
        system: systemPrompt,
        messages: [
          {
            role: 'user',
            content: `Please analyze the following ${langLabel} Temporal workflow code:\n\n\`\`\`${langLabel.toLowerCase()}\n${code}\n\`\`\``,
          },
        ],
      });

      for await (const event of stream) {
        if (
          event.type === 'content_block_delta' &&
          event.delta.type === 'text_delta'
        ) {
          await writer.write(encoder.encode(event.delta.text));
        }
      }
    } catch (err) {
      const message = err instanceof Anthropic.APIError
        ? `API Error ${err.status}: ${err.message}`
        : err instanceof Error
        ? err.message
        : 'Unknown error occurred';

      await writer.write(encoder.encode(`\n\n⚠️ Error: ${message}`));
    } finally {
      await writer.close();
    }
  })();

  return new Response(transformStream.readable, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache, no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}
