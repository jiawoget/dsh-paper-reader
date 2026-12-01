import { createServer } from 'node:http';
import { expect, type BrowserContext } from '@playwright/test';
import { closeServer, tryReplySampleTranslation } from './fixtures.js';

export const VISION_ANSWER = 'A red stripe appears on a blue field.';

interface ImageObservation {
  bytes: Buffer;
  question: string;
  regionText: string;
}

interface ModelPart {
  type: string;
  text?: string;
  image_url?: { url: string };
}

export async function createJourneyEdgeFixtureFiles(context: BrowserContext) {
  const printer = await context.newPage();
  try {
    const style =
      '<style>@page{size:6in 9in;margin:.4in}body{font:16px Arial}section+section{break-before:page}</style>';
    const make = async (html: string) => {
      await printer.setContent(style + html);
      return printer.pdf({ preferCSSPageSize: true, printBackground: true });
    };
    const first = await make(
      '<section><h1>First edition</h1><p>A distinct source for reading.</p>' +
        '<div style="height:3.2in"></div><p>Compare our missing source [7] with our published source [1].</p></section>' +
        '<section><h1>References</h1><p>[1] R. Example. “A named reference”. 2025.</p></section>'
    );
    const second = await make(
      '<section><h1>Second edition</h1><p>Different bytes, same filename.</p></section>'
    );
    const pixels = await printer.evaluate(() => {
      const graphic = document.createElement('canvas');
      graphic.width = 600;
      graphic.height = 780;
      const ink = graphic.getContext('2d')!;
      ink.fillStyle = 'rgb(7, 92, 175)';
      ink.fillRect(0, 0, 600, 780);
      ink.fillStyle = 'rgb(230, 15, 12)';
      ink.fillRect(180, 0, 60, 780);
      return graphic.toDataURL('image/png');
    });
    await printer.setContent(
      '<style>@page{size:600px 780px;margin:0}*{margin:0}img{display:block;width:600px;height:780px}</style><img alt="" src="' +
        pixels +
        '">'
    );
    await printer.locator('img').evaluate(node => (node as HTMLImageElement).decode());
    const raster = await printer.pdf({ preferCSSPageSize: true, printBackground: true });
    return { first, second, raster };
  } finally {
    await printer.close();
  }
}

export async function startVisionFixture() {
  const observations: ImageObservation[] = [];
  const model = { images: false, otherCalls: 0 };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk));
    }
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: { role: string; content: string | ModelPart[] }[];
      };
      const content = body.messages.find(turn => turn.role === 'user')?.content;
      if (model.images && tryReplySampleTranslation(res, content, '块表')) {
        return;
      }
      const png = Array.isArray(content)
        ? content.find(part => part.type === 'image_url')?.image_url?.url
        : undefined;
      if (!Array.isArray(content) || !png?.startsWith('data:image/png;base64,')) {
        model.otherCalls++;
        res.writeHead(422).end();
        return;
      }
      const payload = JSON.parse(content.find(part => part.type === 'text')!.text!) as {
        question: string;
        regionText: string;
      };
      observations.push({ bytes: Buffer.from(png.split(',')[1], 'base64'), ...payload });
      res.setHeader('content-type', 'application/json');
      if (!model.images) {
        res.writeHead(400).end(
          JSON.stringify({
            error: { code: 'unsupported_image_input', message: 'Model does not support images.' }
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [
            { finish_reason: 'stop', message: { role: 'assistant', content: VISION_ANSWER } }
          ]
        })
      );
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  expect(address && typeof address !== 'string').toBe(true);
  return {
    url: `http://127.0.0.1:${(address as { port: number }).port}/v1`,
    observations,
    model,
    close: () => closeServer(server)
  };
}
