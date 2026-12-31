import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');

/**
 * The web app's own widget modules as one script that sets `window.widgets`, to
 * put into a page the real server served. Built with the web app's vite, so what
 * is tested is what ships.
 */
export async function widgetBundle(): Promise<string> {
  const vitePath = createRequire(path.join(webDir, 'package.json')).resolve('vite');
  const vite = (await import(pathToFileURL(vitePath).href)) as any;
  const entry = '\0widgets-entry';
  const lib = (f: string) => JSON.stringify(path.join(webDir, 'src/lib/widgets', f));
  const out = await vite.build({
    root: webDir,
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'widgets-entry',
        resolveId: (id: string) => (id.endsWith('widgets-entry') ? entry : null),
        load: (id: string) =>
          id === entry
            ? `export * from ${lib('locked-frame.ts')}; export * from ${lib('frame-document.ts')}; export * from ${lib('lock-script.ts')};
               export * from ${lib('page-rule.ts')}; export * from ${lib('widget-runs.ts')};`
            : null,
      },
    ],
    build: { write: false, lib: { entry: 'widgets-entry', formats: ['iife'], name: 'widgets', fileName: 'w' } },
  });
  return (Array.isArray(out) ? out[0] : out).output[0].code.replace(/^var widgets\s*=/, 'window.widgets=');
}
