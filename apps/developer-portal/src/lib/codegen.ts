import type { EndpointDoc, SampleLanguage } from '../types';

export function generateSnippet(
  lang: SampleLanguage,
  doc: EndpointDoc,
  rawBody: string,
  baseUrl: string,
  apiKey: string
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const fullUrl = `${cleanBase}${doc.path}`;
  const keyDisplay = apiKey || 'er_live_YOUR_API_KEY';
  const hasBody = ['POST', 'PATCH', 'PUT'].includes(doc.method) && rawBody.trim().length > 0;
  const prettyBody = hasBody ? rawBody.trim() : '';

  if (lang === 'curl') {
    const lines = [`curl -X ${doc.method} "${fullUrl}"`];
    if (doc.auth !== 'Public') {
      lines.push(`  -H "X-Api-Key: ${keyDisplay}"`);
    }
    if (doc.idempotent) {
      lines.push(`  -H "X-Idempotency-Key: $(uuidgen)"`);
    }
    if (hasBody) {
      lines.push(`  -H "Content-Type: application/json"`);
      lines.push(`  -d '${prettyBody.replace(/'/g, "'\\''")}'`);
    }
    return lines.join(' \\\n');
  }

  if (lang === 'python') {
    if (doc.path === '/api/v1/orders' && doc.method === 'POST') {
      return `import asyncio
from erandil import AsyncErandilClient

async def main():
    async with AsyncErandilClient(api_key="${keyDisplay}", base_url="${cleanBase}") as client:
        order = await client.place_order(
            account_id="YOUR_ACCOUNT_UUID",
            symbol_id=1,
            side="BUY",
            qty=0.01,
            order_type="MARKET",
            product_type="SPOT",
        )
        print(order.model_dump_json(indent=2))

asyncio.run(main())`;
    }
    const headersLine =
      doc.auth === 'Public'
        ? '{}'
        : `{"X-Api-Key": "${keyDisplay}"${doc.idempotent ? ', "X-Idempotency-Key": str(uuid.uuid4())' : ''}}`;
    return `import httpx${doc.idempotent ? ', uuid' : ''}

resp = httpx.request(
    "${doc.method}",
    "${fullUrl}",
    headers=${headersLine},${hasBody ? `\n    json=${prettyBody},` : ''}
    timeout=15.0,
)
resp.raise_for_status()
print(resp.json())`;
  }

  // typescript
  if (doc.path === '/api/v1/orders/preview' && doc.method === 'POST') {
    return `import { ErandilClient } from '@erandil/sdk';

const client = new ErandilClient({
  apiKey: '${keyDisplay}',
  baseUrl: '${cleanBase}',
});

const preview = await client.previewOrder(${prettyBody || '{ symbol_id: 1, side: "BUY", qty: "0.05", product_type: "SPOT" }'});
console.log(preview);`;
  }

  return `const res = await fetch('${fullUrl}', {
  method: '${doc.method}',
  headers: {
    'Content-Type': 'application/json',${doc.auth !== 'Public' ? `\n    'X-Api-Key': '${keyDisplay}',` : ''}${doc.idempotent ? `\n    'X-Idempotency-Key': crypto.randomUUID(),` : ''}
  },${hasBody ? `\n  body: JSON.stringify(${prettyBody}),` : ''}
});

console.log(res.status, await res.json());`;
}

export function generateEndpointMarkdown(doc: EndpointDoc, rawBody: string): string {
  const fieldsMd =
    doc.fields.length === 0
      ? '_No parameters required._'
      : [
          '| Name | In | Type | Required | Description |',
          '| --- | --- | --- | --- | --- |',
          ...doc.fields.map(
            (f) => `| \`${f.name}\` | ${f.in} | \`${f.type}\` | ${f.required ? 'Yes' : 'No'} | ${f.description} |`
          ),
        ].join('\n');

  return `# ${doc.method} \`${doc.path}\`

**Category:** ${doc.category} · **Auth:** ${doc.auth}${doc.scope ? ` (\`${doc.scope}\`)` : ''}
**Rate Limit:** ${doc.rateLimitNote}

${doc.description}

## Parameters
${fieldsMd}

${
  rawBody.trim()
    ? `## Example Request Body\n\`\`\`json\n${rawBody.trim()}\n\`\`\`\n`
    : ''
}
## Example Response
\`\`\`json
${JSON.stringify(doc.sampleResponse, null, 2)}
\`\`\`
`;
}
