import { createServer, preview, type PreviewServer, type ViteDevServer } from 'vite';

const loopback = { host: '127.0.0.1', port: 0 };

async function localServer(server: PreviewServer | ViteDevServer) {
  const url = server.resolvedUrls?.local[0];
  if (!url) {
    await server.close();
    throw new Error('Vite did not start a loopback listener');
  }
  return { url, [Symbol.asyncDispose]: () => server.close() };
}

export async function startTestServer(root: string) {
  const server = await createServer({ root, server: loopback });
  try {
    await server.listen();
  } catch (error) {
    await server.close();
    throw error;
  }
  return localServer(server);
}

export async function startPreviewServer(root: string) {
  return localServer(await preview({ root, base: '/tool/', preview: loopback }));
}
