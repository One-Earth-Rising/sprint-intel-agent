// AI cost tracking (2026-12-14): logs each Claude call to the OGA Supabase
// table ai_usage_events, where it is priced from ai_model_prices.
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the Netlify site env;
// without them nothing is logged and the app works as before.

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

export async function logAiUsage(row) {
    if (!SUPABASE_URL || !SERVICE_KEY) return;
    try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/ai_usage_events`, {
            method: 'POST',
            headers: {
                apikey: SERVICE_KEY,
                Authorization: `Bearer ${SERVICE_KEY}`,
                'Content-Type': 'application/json',
                Prefer: 'return=minimal'
            },
            body: JSON.stringify({ app: 'sprint-intel-agent', provider: 'anthropic', ...row })
        });
        if (!r.ok) console.warn('[ai-usage] insert failed', r.status, (await r.text()).slice(0, 200));
    } catch (e) {
        console.warn('[ai-usage] insert threw', String(e));
    }
}

// Reads an Anthropic SSE stream copy and returns the token usage it reports
// (message_start carries input and cache tokens, message_delta the output).
export async function usageFromStream(stream) {
    const usage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0 };
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i).trim();
                buf = buf.slice(i + 1);
                if (!line.startsWith('data:')) continue;
                let ev;
                try { ev = JSON.parse(line.slice(5)); } catch { continue; }
                const u = ev?.message?.usage ?? ev?.usage;
                if (!u) continue;
                if (ev.type === 'message_start') {
                    const cacheRead = Number(u.cache_read_input_tokens ?? 0);
                    usage.input_tokens = Number(u.input_tokens ?? 0) + cacheRead + Number(u.cache_creation_input_tokens ?? 0);
                    usage.cached_tokens = cacheRead;
                }
                if (u.output_tokens !== undefined) usage.output_tokens = Number(u.output_tokens);
            }
        }
    } catch (e) {
        console.warn('[ai-usage] stream read failed', String(e));
    }
    return usage;
}

// Returns the stream to send to the browser; logs usage once the copy is read.
export function trackStream(claudeRes, { purpose, model, startedAt, context }) {
    const [toClient, toMeter] = claudeRes.body.tee();
    const done = usageFromStream(toMeter).then((usage) => logAiUsage({
        purpose, model, ...usage,
        latency_ms: Date.now() - startedAt,
        status: 'ok',
        http_status: claudeRes.status,
        context
    }));
    return { body: toClient, done };
}
